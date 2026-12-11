// Read-only chain views for stockfoil.org (the site's CSP only lets the page call its own origin):
//   GET /api/chain/vault          NAV, supply, NAV per share, holdings, caps, fees, price freshness
//   GET /api/chain/decision/:id   one DecisionRegistry record, as stored on chain
// Nothing here signs or sends; every value is an eth_call against Robinhood Chain mainnet, cached briefly.
import { ethers } from "ethers";

const RPC = (process.env.STOCKFOIL_CHAIN_RPC || "https://rpc.mainnet.chain.robinhood.com").split(",")[0].trim();
const provider = new ethers.JsonRpcProvider(RPC, 4663, { staticNetwork: true });
export const ADDR = {
  vault: "0x6453477185A369732D9C9993f4D62c8bF48cddb8", guard: "0x65cc7dd32Cd13075ABAbE6103A388d09b70389ae",
  registry: "0xa7d1Ae16FEDDEE2f6a1Ba4d7f450dE259Fa5D243", usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
};
const vault = new ethers.Contract(ADDR.vault, [
  "function snapshot() view returns (address[] tokens, uint256[] vals, uint256 total)", "function navUsd() view returns (uint256)",
  "function totalSupply() view returns (uint256)", "function totalAssets() view returns (uint256)", "function pricesFresh() view returns (bool)",
  "function depositCap() view returns (uint256)", "function accountCap() view returns (uint256)",
], provider);
const guard = new ethers.Contract(ADDR.guard, ["function entryFeeBps() view returns (uint16)", "function exitFeeBps() view returns (uint16)", "function paused() view returns (bool)"], provider);
const registry = new ethers.Contract(ADDR.registry, [
  "function count() view returns (uint256)",
  "function get(uint256 id) view returns (tuple(bytes32 rationaleHash, uint64 timestamp, uint16 turnoverBps, uint128 navBefore, uint128 navAfter, string uri))",
], provider);
const SYM = { "0x5fc5360d0400a0fd4f2af552add042d716f1d168": "USDG" };
async function symbol(a) {
  const k = a.toLowerCase(); if (SYM[k]) return SYM[k];
  try { SYM[k] = await new ethers.Contract(a, ["function symbol() view returns (string)"], provider).symbol(); } catch { SYM[k] = a.slice(0, 8); }
  if (SYM[k] === "SGOV" || SYM[k] === "BILL") SYM[k] = "SGOV";
  return SYM[k];
}
async function again(fn, tries = 4) { for (let i = 1; ; i++) { try { return await fn(); } catch (e) { if (i >= tries || e.code === "CALL_EXCEPTION") throw e; await new Promise((r) => setTimeout(r, 1500 * i)); } } }
const cache = new Map();
const cached = async (key, ms, fn) => { const c = cache.get(key); if (c && Date.now() - c.at < ms) return c.v; const v = await fn(); cache.set(key, { at: Date.now(), v }); return v; };

export const vaultView = () => cached("vault", 30_000, async () => {
  const [[tokens, vals, total], supply, assets, fresh, dcap, acap, inFee, outFee, paused, decisions] = await Promise.all([
    again(() => vault.snapshot()), again(() => vault.totalSupply()), again(() => vault.totalAssets()), again(() => vault.pricesFresh()).catch(() => null),
    again(() => vault.depositCap()), again(() => vault.accountCap()), again(() => guard.entryFeeBps()), again(() => guard.exitFeeBps()),
    again(() => guard.paused()).catch(() => null), again(() => registry.count()),
  ]);
  const nav = Number(ethers.formatUnits(total, 18)), sup = Number(ethers.formatUnits(supply, 12)); // sfIDX has 12 decimals (6 + the 6 offset)
  const holdings = [];
  for (let i = 0; i < tokens.length; i++) { const v = Number(ethers.formatUnits(vals[i], 18)); if (v > 0) holdings.push({ sym: await symbol(tokens[i]), token: tokens[i], valueUsd: +v.toFixed(4), weightPct: nav ? +((v / nav) * 100).toFixed(2) : 0 }); }
  holdings.sort((a, b) => b.valueUsd - a.valueUsd);
  return {
    chainId: 4663, vault: ADDR.vault, registry: ADDR.registry, base: ADDR.usdg, at: new Date().toISOString(),
    navUsd: +nav.toFixed(4), totalAssetsUsdg: Number(ethers.formatUnits(assets, 6)), supply: sup, navPerShare: sup ? +(nav / sup).toFixed(6) : null,
    pricesFresh: fresh, paused, decisions: Number(decisions), holdings,
    caps: { totalUsdg: Number(ethers.formatUnits(dcap, 6)), perAddressUsdg: Number(ethers.formatUnits(acap, 6)) },
    fees: { entryBps: Number(inFee), exitBps: Number(outFee) },
  };
});

export const decisionView = (id) => cached("d" + id, 300_000, async () => {
  const n = Number(await again(() => registry.count()));
  if (!(id >= 0 && id < n)) throw Object.assign(new Error(`No decision #${id} on chain yet (there are ${n}).`), { status: 404 });
  const d = await again(() => registry.get(id));
  return { id, count: n, registry: ADDR.registry, rationaleHash: d.rationaleHash, timestamp: new Date(Number(d.timestamp) * 1000).toISOString(),
    turnoverPct: Number(d.turnoverBps) / 100, navBeforeUsd: Number(ethers.formatUnits(d.navBefore, 18)), navAfterUsd: Number(ethers.formatUnits(d.navAfter, 18)), uri: d.uri };
});
