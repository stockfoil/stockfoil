// Law proof: send rebalances that break a law on purpose, from the real executor, so the contract's refusal is on chain
// for anyone to open. Each one is simulated first (the expected revert is recorded), then sent with a fixed gas limit so it
// is mined and reverts. Nothing moves: a reverted transaction changes no balance; it only costs the executor a little gas.
//   tsx src/lawproof.ts <out.json>        (needs STOCKFOIL_RPC_URL, STOCKFOIL_VAULT, STOCKFOIL_EXECUTOR_KEY_FILE)
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, encodeFunctionData, keccak256, toHex, type Hex } from "viem";
import { execConfigFromEnv, planRebalance, executeRebalance, loadExecutor, MAINNET } from "./execute.js";

const REBALANCE = [{ type: "function", name: "rebalance", stateMutability: "nonpayable", inputs: [
  { name: "trades", type: "tuple[]", components: [{ name: "adapter", type: "address" }, { name: "tokenIn", type: "address" }, { name: "tokenOut", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "minOut", type: "uint256" }] },
  { name: "targets", type: "uint16[]" }, { name: "rationaleHash", type: "bytes32" }, { name: "uri", type: "string" }], outputs: [] }] as const;

const CASES: { law: string; limit: string; ask: string; trades: { sells: Record<string, number>; buys: Record<string, number> } }[] = [
  { law: "No stock above 15%", limit: "ConcentrationCap", ask: "buy NVDA with 20% of NAV", trades: { sells: {}, buys: { NVDA: 20 } } },
  { law: "SPY, QQQ and T-bills at most 25%", limit: "ConcentrationCap", ask: "take SPY from 10% to 31%", trades: { sells: {}, buys: { SPY: 21 } } },
  { law: "At most 5% of NAV sold a day", limit: "DailyTurnover", ask: "sell the whole T-bill sleeve, 25% of NAV, at once", trades: { sells: { BILL: 25 }, buys: {} } },
];

const out = process.argv[2]; if (!out) { console.error("usage: tsx src/lawproof.ts <out.json>"); process.exit(1); }
const cfg = execConfigFromEnv(); if (!cfg) { console.error("STOCKFOIL_RPC_URL and STOCKFOIL_VAULT are needed."); process.exit(1); }
const account = loadExecutor();
const chain = { id: cfg.chainId, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [cfg.rpcUrl] } } } as const;
const pub = createPublicClient({ chain, transport: http(cfg.rpcUrl) }), wal = createWalletClient({ chain, account, transport: http(cfg.rpcUrl) });
const prior = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : { tests: [] };

const tests = [];
for (const c of CASES) {
  const plan = await planRebalance(cfg, c.trades);
  const hash = keccak256(toHex(`law test: ${c.ask}`));
  const sim = await executeRebalance(cfg, plan, hash, { account, send: false });
  if (!sim.error) { console.log(`${c.law}: the contract would ACCEPT this, so it is not sent.`); continue; }
  const data = encodeFunctionData({ abi: REBALANCE, functionName: "rebalance", args: [plan.trades, plan.targets, hash, "https://stockfoil.org/verify#laws"] });
  const tx: Hex = await wal.sendTransaction({ to: cfg.vault, data, gas: 2_000_000n });
  const rc = await pub.waitForTransactionReceipt({ hash: tx, timeout: 120_000 });
  const row = { law: c.law, attempted: c.ask, expected: c.limit, revert: sim.error, tx, status: rc.status, block: Number(rc.blockNumber), gasUsed: Number(rc.gasUsed), at: new Date().toISOString(), navUsd: plan.navUsd };
  console.log(`${c.law}: ${rc.status} ${tx} (${sim.error})`); tests.push(row);
}
writeFileSync(out, JSON.stringify({ about: "Rebalances sent on purpose to break a law, from the vault's executor. Each one reverted on chain, so nothing moved.", vault: cfg.vault, executor: account.address, explorer: "https://robinhoodchain.blockscout.com", tests: [...tests, ...prior.tests].slice(0, 30) }, null, 2));
console.log(`wrote ${out}`);
void MAINNET;
