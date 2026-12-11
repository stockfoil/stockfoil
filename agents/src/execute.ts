// Turns a Warden-approved decision into a real IndexVault.rebalance() call.
//   plan     -> read the vault, size every leg from the oracle, quote each leg on Uniswap, build targets
//   simulate -> eth_call from the executor; any contract error is reported, nothing is sent
//   send     -> only when asked, signed with the executor key (file outside the repo, never printed)
// The contract re-checks everything; this module only decides what is worth signing.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, decodeEventLog, defineChain, formatUnits,
  getAddress, http, keccak256, encodeAbiParameters, parseAbi, type Account, type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const VAULT = parseAbi([
  "function asset() view returns (address)",
  "function guard() view returns (address)",
  "function executor() view returns (address)",
  "function snapshot() view returns (address[] tokens, uint256[] vals, uint256 total)",
  "function rebalance((address adapter, address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut)[] trades, uint16[] targets, bytes32 rationaleHash, string uri) returns (uint256)",
  "event Rebalanced(uint256 indexed decisionId, uint256 navBefore, uint256 navAfter, uint256 turnoverBps)",
  "error NotExecutor()", "error Paused()", "error Reentered()", "error TooManyTrades()", "error AdapterNotAllowed(address)",
  "error UnknownToken(address)", "error NotBuyable(address)", "error SameToken()", "error OverSpent(uint256,uint256)",
  "error Slippage(uint256 got, uint256 minOut)", "error ValueLoss(uint256,uint256)", "error ConcentrationCap(address token, uint256 weightBps, uint256 capBps)",
  "error CashBuffer(uint256 cashBps, uint256 minBps)", "error DailyTurnover(uint256 usedBps, uint256 maxBps)", "error BadTargets()", "error EmptyVault()",
  "error WeeklyLoss(uint256 usedBps, uint256 maxBps)",
  "error StalePrice(address token)", "error BadPrice(address token)", "error OraclePaused(address token)", "error CorporateAction(address token)",
  "error SequencerDown()", "error SequencerGrace()",
]);
const GUARD = parseAbi([
  "function price(address) view returns (uint256)",
  "function config(address) view returns ((address feed, uint32 maxAge, uint16 maxWeightBps, uint8 decimals, bool listed, bool buyable))",
  "function minCashBps() view returns (uint16)",
  "function paused() view returns (bool)",
  "function adapterAllowed(address) view returns (bool)",
]);
const ERC20 = parseAbi(["function symbol() view returns (string)", "function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)"]);
const ADAPTER = parseAbi(["function feeFor(bytes32) view returns (uint24)"]);
const QUOTER_ABI = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160, uint32, uint256)",
]);

export const MAINNET = { chainId: 4663, rpc: "https://rpc.mainnet.chain.robinhood.com", adapter: "0x74D6EFbd6212004e9CaCC81127cCc196EEb3b586" as Address, quoter: "0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7" as Address };
const ALIAS: Record<string, string> = { BILL: "SGOV" }; // clerks' name -> token symbol on chain

export interface ExecConfig { rpcUrl: string; chainId: number; vault: Address; adapter: Address; quoter: Address; minOutBufferBps: number; uri: string }

export function execConfigFromEnv(env = process.env): ExecConfig | null {
  if (!env.STOCKFOIL_VAULT || !env.STOCKFOIL_RPC_URL) return null;
  return {
    rpcUrl: env.STOCKFOIL_RPC_URL,
    chainId: Number(env.STOCKFOIL_CHAIN_ID ?? MAINNET.chainId),
    vault: getAddress(env.STOCKFOIL_VAULT),
    adapter: getAddress(env.STOCKFOIL_ADAPTER ?? MAINNET.adapter),
    quoter: getAddress(env.STOCKFOIL_QUOTER ?? MAINNET.quoter),
    minOutBufferBps: Number(env.STOCKFOIL_MINOUT_BUFFER_BPS ?? 30),
    uri: env.STOCKFOIL_RATIONALE_URI ?? "https://stockfoil.org/data/cycles.json",
  };
}

/** The executor key lives in a file outside the repo (mode 600). It is read here and never logged. */
export function loadExecutor(path = process.env.STOCKFOIL_EXECUTOR_KEY_FILE ?? `${homedir()}/.stockfoil-mainnet/executor.key`): Account {
  const key = readFileSync(path, "utf8").trim() as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${path} does not hold a private key`);
  return privateKeyToAccount(key);
}

export interface Trade { adapter: Address; tokenIn: Address; tokenOut: Address; amountIn: bigint; minOut: bigint }
export interface Leg { sym: string; side: "sell" | "buy"; usd: number; amountIn: string; quotedOut: string; minOut: string; fee: number }
export interface Plan { navUsd: number; trades: Trade[]; targets: number[]; legs: Leg[]; skipped: string[] }

function chainOf(cfg: ExecConfig) {
  return defineChain({ id: cfg.chainId, name: `chain ${cfg.chainId}`, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [cfg.rpcUrl] } } });
}

const pairKey = (a: Address, b: Address) => {
  const [x, y] = a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "address" }], [x, y]));
};

/** Size and quote every leg of the final (Warden-approved) trades, and build the published targets. */
export async function planRebalance(cfg: ExecConfig, final: { sells: Record<string, number>; buys: Record<string, number> }): Promise<Plan> {
  const c = createPublicClient({ chain: chainOf(cfg), transport: http(cfg.rpcUrl) });
  const [base, guard] = await Promise.all([
    c.readContract({ address: cfg.vault, abi: VAULT, functionName: "asset" }),
    c.readContract({ address: cfg.vault, abi: VAULT, functionName: "guard" }),
  ]);
  const [tokens, vals, total] = await c.readContract({ address: cfg.vault, abi: VAULT, functionName: "snapshot" });
  if (total === 0n) throw new Error("The vault is empty (NAV 0): nothing to rebalance until someone deposits.");
  const syms = await Promise.all(tokens.map((t) => c.readContract({ address: t, abi: ERC20, functionName: "symbol" })));
  const idx = (sym: string) => syms.indexOf(ALIAS[sym] ?? sym);
  const navUsd = Number(formatUnits(total, 18));
  const trades: Trade[] = [], legs: Leg[] = [], skipped: string[] = [];
  const delta = new Array<bigint>(tokens.length).fill(0n); // USD 18d change per slot

  const quote = async (tokenIn: Address, tokenOut: Address, amountIn: bigint) => {
    const other = tokenIn === base ? tokenOut : tokenIn;
    const fee = await c.readContract({ address: cfg.adapter, abi: ADAPTER, functionName: "feeFor", args: [pairKey(base, other)] });
    if (!fee) throw new Error(`The adapter has no pool set for ${other}`);
    const { result } = await c.simulateContract({ address: cfg.quoter, abi: QUOTER_ABI, functionName: "quoteExactInputSingle", args: [{ tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }] });
    return { out: result[0], fee };
  };
  const leg = async (sym: string, side: "sell" | "buy", pct: number) => {
    const i = idx(sym);
    if (sym === "USDG" || pct <= 0) return; // cash is the other side of every trade
    if (i < 0 || tokens[i] === base) { skipped.push(`${sym} (not listed in the vault)`); return; }
    const token = tokens[i];
    const usd = (total * BigInt(Math.round(pct * 100))) / 10_000n; // 18d
    const [price, cfgT, bal] = await Promise.all([
      c.readContract({ address: guard, abi: GUARD, functionName: "price", args: [token] }),
      c.readContract({ address: guard, abi: GUARD, functionName: "config", args: [token] }),
      c.readContract({ address: token, abi: ERC20, functionName: "balanceOf", args: [cfg.vault] }),
    ]);
    let tokenIn: Address, tokenOut: Address, amountIn: bigint, outDec: number;
    if (side === "sell") {
      amountIn = (usd * 10n ** BigInt(cfgT.decimals)) / price;
      if (amountIn > bal) amountIn = bal;
      if (amountIn === 0n) { skipped.push(`${sym} (vault holds none)`); return; }
      [tokenIn, tokenOut, outDec] = [token, base, 6];
      delta[i] -= usd;
    } else {
      amountIn = usd / 10n ** 12n; // USDG has 6 decimals
      [tokenIn, tokenOut, outDec] = [base, token, cfgT.decimals];
      delta[i] += usd;
    }
    const { out, fee } = await quote(tokenIn, tokenOut, amountIn);
    const minOut = (out * BigInt(10_000 - cfg.minOutBufferBps)) / 10_000n; // the vault also enforces oracle - 0.5%
    trades.push({ adapter: cfg.adapter, tokenIn, tokenOut, amountIn, minOut });
    legs.push({ sym, side, usd: Number(formatUnits(usd, 18)), amountIn: formatUnits(amountIn, side === "sell" ? cfgT.decimals : 6), quotedOut: formatUnits(out, outDec), minOut: formatUnits(minOut, outDec), fee });
  };
  // sells first so their cash funds the buys
  for (const [s, p] of Object.entries(final.sells)) await leg(s, "sell", p);
  for (const [s, p] of Object.entries(final.buys)) await leg(s, "buy", p);

  // published targets: expected weights after the trades, capped, cash takes the remainder
  const targets: number[] = [];
  let sum = 0;
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i] === base) { targets.push(0); continue; }
    const cap = (await c.readContract({ address: guard, abi: GUARD, functionName: "config", args: [tokens[i]] })).maxWeightBps;
    const v = vals[i] + delta[i];
    const w = v > 0n ? Number((v * 10_000n) / total) : 0;
    targets.push(Math.min(w, cap));
    sum += targets[i];
  }
  const minCash = await c.readContract({ address: guard, abi: GUARD, functionName: "minCashBps" });
  const cash = 10_000 - sum;
  if (cash < minCash) throw new Error(`After these trades cash would be ${cash / 100}%, under the ${minCash / 100}% floor.`);
  targets.push(cash);
  return { navUsd, trades, targets, legs, skipped };
}

/** Explains a revert in the contract's own words. */
export function revertReason(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (r?.data?.errorName) return `${r.data.errorName}(${(r.data.args ?? []).map(String).join(", ")})`;
    return e.shortMessage;
  }
  return (e as Error).message;
}

export interface ExecResult { simulated: boolean; sent: boolean; txHash?: Hex; decisionId?: number; navBeforeUsd?: number; navAfterUsd?: number; error?: string; gasEstimate?: string }

/** Simulates the rebalance from the executor; sends it only if `send` and the simulation passed. */
export async function executeRebalance(cfg: ExecConfig, plan: Plan, rationaleHash: Hex, opts: { account: Account | Address; send: boolean }): Promise<ExecResult> {
  const chain = chainOf(cfg);
  const c = createPublicClient({ chain, transport: http(cfg.rpcUrl) });
  if ((await c.getChainId()) !== cfg.chainId) throw new Error(`RPC is not chain ${cfg.chainId}`);
  const from = typeof opts.account === "string" ? opts.account : opts.account.address;
  const onchainExecutor = await c.readContract({ address: cfg.vault, abi: VAULT, functionName: "executor" });
  if (getAddress(onchainExecutor) !== getAddress(from)) return { simulated: false, sent: false, error: `This key (${from}) is not the vault's executor (${onchainExecutor}).` };
  if (!plan.trades.length) return { simulated: false, sent: false, error: "Nothing to trade." };
  const args = [plan.trades, plan.targets, rationaleHash, cfg.uri] as const;
  let gas: bigint;
  try {
    await c.simulateContract({ address: cfg.vault, abi: VAULT, functionName: "rebalance", args, account: from });
    gas = await c.estimateContractGas({ address: cfg.vault, abi: VAULT, functionName: "rebalance", args, account: from });
  } catch (e) {
    return { simulated: true, sent: false, error: revertReason(e) };
  }
  if (!opts.send) return { simulated: true, sent: false, gasEstimate: gas.toString() };
  const balance = await c.getBalance({ address: from });
  const price = await c.getGasPrice();
  if (balance < (gas * price * 3n) / 2n) return { simulated: true, sent: false, error: `The executor needs gas: it holds ${formatUnits(balance, 18)} ETH, about ${formatUnits((gas * price * 3n) / 2n, 18)} is needed.` };
  const w = createWalletClient({ chain, transport: http(cfg.rpcUrl), account: opts.account });
  const txHash = await w.writeContract({ address: cfg.vault, abi: VAULT, functionName: "rebalance", args, account: opts.account, chain, gas: (gas * 12n) / 10n });
  const rc = await c.waitForTransactionReceipt({ hash: txHash });
  if (rc.status !== "success") return { simulated: true, sent: true, txHash, error: "The transaction reverted on chain." };
  for (const log of rc.logs) {
    if (getAddress(log.address) !== getAddress(cfg.vault)) continue;
    try {
      const ev = decodeEventLog({ abi: VAULT, data: log.data, topics: log.topics });
      if (ev.eventName === "Rebalanced") {
        return { simulated: true, sent: true, txHash, decisionId: Number(ev.args.decisionId), navBeforeUsd: Number(formatUnits(ev.args.navBefore, 18)), navAfterUsd: Number(formatUnits(ev.args.navAfter, 18)) };
      }
    } catch { /* other events */ }
  }
  return { simulated: true, sent: true, txHash };
}

/** NAV, supply and weights of the real vault, for the public log. */
export async function vaultSummary(cfg: ExecConfig) {
  const c = createPublicClient({ chain: chainOf(cfg), transport: http(cfg.rpcUrl) });
  const V2 = parseAbi(["function totalSupply() view returns (uint256)", "function decimals() view returns (uint8)", "function turnoverUsedBps() view returns (uint256)"]);
  const [[tokens, vals, total], supply, dec, used] = await Promise.all([
    c.readContract({ address: cfg.vault, abi: VAULT, functionName: "snapshot" }),
    c.readContract({ address: cfg.vault, abi: V2, functionName: "totalSupply" }),
    c.readContract({ address: cfg.vault, abi: V2, functionName: "decimals" }),
    c.readContract({ address: cfg.vault, abi: V2, functionName: "turnoverUsedBps" }),
  ]);
  const syms = await Promise.all(tokens.map((t) => c.readContract({ address: t, abi: ERC20, functionName: "symbol" })));
  const navUsd = Number(formatUnits(total, 18)), sup = Number(formatUnits(supply, dec));
  return {
    chainId: cfg.chainId, address: cfg.vault, navUsd, supply: sup, navPerShare: sup ? Math.round((navUsd / sup) * 10_000) / 10_000 : 1,
    usedTurnoverPct: Number(used) / 100,
    weights: tokens.map((_, i) => ({ sym: syms[i] === "SGOV" ? "BILL" : syms[i], weightPct: total > 0n ? Number((vals[i] * 10_000n) / total) / 100 : 0 })),
  };
}
