// Read-only access to a deployed Stockfoil Index, and unsigned transaction building.
// Configure with STOCKFOIL_RPC_URL, STOCKFOIL_CHAIN_ID, STOCKFOIL_VAULT. Nothing here holds or asks for a key.
import { ASSETS, type Holding } from "./data.js";
import { createPublicClient, defineChain, encodeFunctionData, formatUnits, getAddress, http, isAddress, parseAbi, parseUnits, type Address } from "viem";

export const VAULT_ABI = parseAbi([
  "function asset() view returns (address)",
  "function guard() view returns (address)",
  "function registry() view returns (address)",
  "function snapshot() view returns (address[] tokens, uint256[] vals, uint256 total)",
  "function totalSupply() view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function turnoverUsedBps() view returns (uint256)",
  "function turnoverDay() view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function previewDeposit(uint256 assets) view returns (uint256)",
  "function maxDeposit(address) view returns (uint256)",
]);
export const ERC20_ABI = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);
export const REGISTRY_ABI = parseAbi([
  "function count() view returns (uint256)",
  "function get(uint256 id) view returns ((bytes32 rationaleHash, uint64 timestamp, uint16 turnoverBps, uint128 navBefore, uint128 navAfter, string uri))",
]);

export interface ChainConfig { rpcUrl: string; chainId: number; vault: Address }

export function chainConfigFromEnv(env = process.env): ChainConfig | null {
  const { STOCKFOIL_RPC_URL: rpcUrl, STOCKFOIL_VAULT: vault, STOCKFOIL_CHAIN_ID: id } = env;
  if (!rpcUrl || !vault) return null;
  if (!isAddress(vault)) throw new Error(`STOCKFOIL_VAULT is not an address: ${vault}`);
  return { rpcUrl, chainId: Number(id ?? 4663), vault: getAddress(vault) };
}

function client(cfg: ChainConfig) {
  const chain = defineChain({ id: cfg.chainId, name: `chain ${cfg.chainId}`, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [cfg.rpcUrl] } } });
  return createPublicClient({ chain, transport: http(cfg.rpcUrl) });
}

export async function readComposition(cfg: ChainConfig) {
  const c = client(cfg);
  const [snap, supply, used, sdec] = await Promise.all([
    c.readContract({ address: cfg.vault, abi: VAULT_ABI, functionName: "snapshot" }),
    c.readContract({ address: cfg.vault, abi: VAULT_ABI, functionName: "totalSupply" }),
    c.readContract({ address: cfg.vault, abi: VAULT_ABI, functionName: "turnoverUsedBps" }),
    c.readContract({ address: cfg.vault, abi: VAULT_ABI, functionName: "decimals" }),
  ]);
  const [tokens, vals, total] = snap;
  const syms = await Promise.all(tokens.map((t) => c.readContract({ address: t, abi: ERC20_ABI, functionName: "symbol" }).catch(() => t)));
  const nav = Number(formatUnits(total, 18));
  return {
    navUsd: nav,
    supply: Number(formatUnits(supply, sdec)),
    usedTurnoverPct: Number(used) / 100,
    holdings: tokens.map((t, i) => {
      const sym = ALIAS[syms[i]] ?? syms[i];
      return { sym, ...(sym !== syms[i] ? { ticker: syms[i] } : {}), token: t, valueUsd: Number(formatUnits(vals[i], 18)), weightPct: total > 0n ? Number((vals[i] * 10_000n) / total) / 100 : 0 };
    }),
  };
}

// The clerks call the T-bill sleeve BILL; on Robinhood Chain it is the SGOV token.
const ALIAS: Record<string, string> = { SGOV: "BILL" };

/** The vault's real holdings in the shape the Warden's review uses (weights in % of NAV). */
export async function chainHoldings(cfg: ChainConfig): Promise<{ holdings: Holding[]; usedTurnoverPct: number; navUsd: number }> {
  const c = await readComposition(cfg);
  const holdings = c.holdings.map((h) => {
    const meta = ASSETS.find((a) => a.sym === h.sym) ?? { sym: h.sym, name: h.sym, kind: "stock" as const, sector: "other" };
    return { ...meta, w: h.weightPct };
  });
  return { holdings, usedTurnoverPct: c.usedTurnoverPct, navUsd: c.navUsd };
}

export async function readDecisions(cfg: ChainConfig, limit: number) {
  const c = client(cfg);
  const reg = await c.readContract({ address: cfg.vault, abi: VAULT_ABI, functionName: "registry" });
  const n = Number(await c.readContract({ address: reg, abi: REGISTRY_ABI, functionName: "count" }));
  const ids = Array.from({ length: Math.min(limit, n) }, (_, i) => n - 1 - i);
  return Promise.all(ids.map(async (id) => {
    const d = await c.readContract({ address: reg, abi: REGISTRY_ABI, functionName: "get", args: [BigInt(id)] });
    return { registryId: id, rationaleHash: d.rationaleHash, timestamp: new Date(Number(d.timestamp) * 1000).toISOString(), turnoverPct: d.turnoverBps / 100, navBeforeUsd: Number(formatUnits(d.navBefore, 18)), navAfterUsd: Number(formatUnits(d.navAfter, 18)), uri: d.uri };
  }));
}

/** Two unsigned transactions: approve the vault for the stablecoin, then deposit. The user signs them in their own wallet. */
export async function buildDeposit(cfg: ChainConfig, amount: string, receiver: string) {
  if (!isAddress(receiver)) throw new Error(`receiver is not an address: ${receiver}`);
  if (!/^\d+(\.\d+)?$/.test(amount)) throw new Error(`amount must be a positive decimal number, got "${amount}"`);
  const c = client(cfg);
  const asset = await c.readContract({ address: cfg.vault, abi: VAULT_ABI, functionName: "asset" });
  const [dec, sym, max, sdec] = await Promise.all([
    c.readContract({ address: asset, abi: ERC20_ABI, functionName: "decimals" }),
    c.readContract({ address: asset, abi: ERC20_ABI, functionName: "symbol" }),
    c.readContract({ address: cfg.vault, abi: VAULT_ABI, functionName: "maxDeposit", args: [getAddress(receiver)] }),
    c.readContract({ address: cfg.vault, abi: VAULT_ABI, functionName: "decimals" }),
  ]);
  const amt = parseUnits(amount, dec);
  if (amt === 0n) throw new Error("amount must be above 0");
  if (max === 0n) throw new Error("The vault isn't taking cash deposits right now: it is paused, a held stock's price is stale (deposits open while US markets are trading), or the deposit cap is reached. Try again during market hours.");
  if (amt > max) throw new Error(`At most ${formatUnits(max, dec)} ${sym} can be deposited for this address right now (launch deposit cap).`);
  const shares = await c.readContract({ address: cfg.vault, abi: VAULT_ABI, functionName: "previewDeposit", args: [amt] });
  return {
    chainId: cfg.chainId,
    asset: { address: asset, symbol: sym, decimals: dec },
    expectedShares: formatUnits(shares, sdec),
    note: "Shares are priced after a 0.3% entry fee that stays in the vault for existing holders.",
    transactions: [
      { step: 1, description: `Approve the vault to take ${amount} ${sym}`, to: asset, value: "0", data: encodeFunctionData({ abi: ERC20_ABI, functionName: "approve", args: [cfg.vault, amt] }) },
      { step: 2, description: `Deposit ${amount} ${sym} into the vault for ${getAddress(receiver)}`, to: cfg.vault, value: "0", data: encodeFunctionData({ abi: VAULT_ABI, functionName: "deposit", args: [amt, getAddress(receiver)] }) },
    ],
  };
}
