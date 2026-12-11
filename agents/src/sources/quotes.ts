// Real price impact for each trade leg: Uniswap v3 QuoterV2 on Robinhood Chain mainnet, compared with the Chainlink
// price the vault itself would use for minOut. Read-only eth_calls; nothing is sent.
import { createPublicClient, http, parseAbi, formatUnits, parseUnits, type Address } from "viem";

export const MAINNET_RPC = process.env.STOCKFOIL_QUOTE_RPC ?? "https://rpc.mainnet.chain.robinhood.com";
const QUOTER: Address = "0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7";
const USDG: Address = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";

// basket symbol -> Robinhood Chain mainnet token and Chainlink feed (docs.robinhood.com/chain/contracts, Chainlink directory)
export const MARKETS: Record<string, { token: Address; feed?: Address }> = {
  NVDA: { token: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC", feed: "0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15" },
  MSFT: { token: "0xe93237C50D904957Cf27E7B1133b510C669c2e74", feed: "0x45C3C877C15E6BA2EBB19eA114Ea508d14C1Af2E" },
  AAPL: { token: "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9", feed: "0x6B22A786bAa607d76728168703a39Ea9C99f2cD0" },
  AMZN: { token: "0x12f190a9F9d7D37a250758b26824B97CE941bF54", feed: "0xD5a1508ceD74c084eBf3cBe853e2C968fB2a651C" },
  GOOGL: { token: "0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3", feed: "0xF6f373a037c30F0e5010d854385cA89185AE638b" },
  META: { token: "0xc0D6457C16Cc70d6790Dd43521C899C87ce02f35", feed: "0x7C38C00C30BEe9378381E7B6135d7283356D71b1" },
  TSLA: { token: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d", feed: "0x4A1166a659A55625345e9515b32adECea5547C38" },
  AVGO: { token: "0x156E175DD063a8cE274C50654eF40e0032b3fbcF" }, // pool exists, no Chainlink feed yet
  JPM: { token: "0x07c44dA0848960bFf894F17584dB8B2F60B2409E" }, // no live pool, no feed
  BILL: { token: "0x92FD66527192E3e61d4DDd13322Aa222DE86F9B5", feed: "0xa0DF4ee0fFf975306345875E3548Fcc519577A11" }, // SGOV
  SPY: { token: "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C", feed: "0x319724394D3A0e3669269846abE664Cd621f9f6A" }, // S&P 500 ETF
  QQQ: { token: "0xD5f3879160bc7c32ebb4dC785F8a4F505888de68", feed: "0x80901d846d5D7B030F26B480776EE3b29374C2ae" }, // Nasdaq-100 ETF
  AMD: { token: "0x86923f96303D656E4aa86D9d42D1e57ad2023fdC", feed: "0x943A29E7ae51A4798823ca9eEd2ed533B2A22C72" },
  MU: { token: "0xfF080c8ce2E5feadaCa0Da81314Ae59D232d4afD", feed: "0x425EEFdCf05ed6526C3cE61Af99429A228a6d596" },
};

const QUOTER_ABI = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);
const FEED_ABI = parseAbi(["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)", "function decimals() view returns (uint8)"]);

export interface LegQuote { sym: string; side: "buy" | "sell"; usd: number; impactPct: number | null; fee?: number; note?: string }

export async function quoteLegs(legs: { sym: string; side: "buy" | "sell"; usd: number }[]): Promise<LegQuote[]> {
  const c = createPublicClient({ transport: http(MAINNET_RPC) });
  const price = async (feed: Address) => {
    const [, ans] = await c.readContract({ address: feed, abi: FEED_ABI, functionName: "latestRoundData" });
    const d = await c.readContract({ address: feed, abi: FEED_ABI, functionName: "decimals" });
    return Number(formatUnits(ans, d));
  };
  const best = async (tokenIn: Address, tokenOut: Address, amountIn: bigint) => {
    let out = 0n, fee = 0;
    for (const f of [500, 3000, 10000]) {
      try {
        const r = await c.simulateContract({ address: QUOTER, abi: QUOTER_ABI, functionName: "quoteExactInputSingle", args: [{ tokenIn, tokenOut, amountIn, fee: f, sqrtPriceLimitX96: 0n }] });
        if (r.result[0] > out) { out = r.result[0]; fee = f; }
      } catch { /* no pool at this tier */ }
    }
    return { out, fee };
  };
  return Promise.all(legs.map(async (l): Promise<LegQuote> => {
    if (l.sym === "USDG") return { ...l, impactPct: 0, note: "cash" };
    const m = MARKETS[l.sym];
    if (!m) return { ...l, impactPct: null, note: "not tokenized on Robinhood Chain" };
    if (!m.feed) return { ...l, impactPct: null, note: "no Chainlink feed, the vault can't value it" };
    const px = await price(m.feed);
    if (l.side === "buy") {
      const { out, fee } = await best(USDG, m.token, parseUnits(l.usd.toFixed(6), 6));
      if (!out) return { ...l, impactPct: null, note: "no live pool" };
      const got = Number(formatUnits(out, 18)) * px;
      return { ...l, fee, impactPct: Math.round((1 - got / l.usd) * 10_000) / 100 };
    }
    const { out, fee } = await best(m.token, USDG, parseUnits((l.usd / px).toFixed(18), 18));
    if (!out) return { ...l, impactPct: null, note: "no live pool" };
    return { ...l, fee, impactPct: Math.round((1 - Number(formatUnits(out, 6)) / l.usd) * 10_000) / 100 };
  }));
}

/** What can actually trade on Robinhood Chain today: a token, a Chainlink feed (so the vault can value it) and a pool. */
export function tradability() {
  const ok: string[] = [], not: string[] = [];
  for (const sym of ["NVDA", "MSFT", "AAPL", "AMZN", "GOOGL", "META", "TSLA", "AMD", "MU", "SPY", "QQQ", "AVGO", "BRK.B", "JPM", "BILL"]) {
    const m = MARKETS[sym];
    if (m?.feed) ok.push(sym === "BILL" ? "BILL (SGOV)" : sym);
    else not.push(`${sym} (${!m ? "not tokenized on Robinhood Chain" : "no Chainlink feed"})`);
  }
  return { ok, not };
}
