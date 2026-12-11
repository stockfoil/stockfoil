// On-chain execution against a local fork of Robinhood Chain mainnet: the real deployed vault, real USDG, real
// Chainlink feeds and Uniswap pools. Nothing leaves the fork. Skipped without anvil or network.
// Prices must be fresh (US market hours) for buys to pass; outside them the test reports the StalePrice and skips.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createTestClient, http, parseAbi, parseUnits, keccak256, toHex, type Address } from "viem";
import { MAINNET, planRebalance, executeRebalance, type ExecConfig } from "../src/execute.js";

const ANVIL = join(homedir(), ".foundry/bin/anvil");
const PORT = 8552, RPC = `http://127.0.0.1:${PORT}`;
const VAULT: Address = "0x6453477185A369732D9C9993f4D62c8bF48cddb8";
const EXECUTOR: Address = "0xDd8BF7F1830Af596b267Cf10Fd7C4721863BFD3E";
const USDG: Address = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const USDG_POOL: Address = "0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3"; // NVDA/USDG pool, a USDG holder to fund the fork
const ALICE: Address = "0x00000000000000000000000000000000000a11ce";
const ERC20 = parseAbi(["function transfer(address,uint256) returns (bool)", "function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const V = parseAbi(["function deposit(uint256,address) returns (uint256)", "function totalAssets() view returns (uint256)"]);

let anvil: ChildProcess | undefined;
let ready = false;
const cfg: ExecConfig = { rpcUrl: RPC, chainId: 4663, vault: VAULT, adapter: MAINNET.adapter, quoter: MAINNET.quoter, minOutBufferBps: 30, uri: "test://fork" };
const pub = createPublicClient({ transport: http(RPC) });
const tc = createTestClient({ mode: "anvil", transport: http(RPC) });

async function as(who: Address, fn: () => Promise<unknown>) {
  await tc.impersonateAccount({ address: who });
  await tc.setBalance({ address: who, value: parseUnits("1", 18) });
  try { return await fn(); } finally { await tc.stopImpersonatingAccount({ address: who }); }
}
const send = (from: Address, to: Address, abi: any, functionName: string, args: unknown[]) =>
  as(from, async () => {
    const { request } = await pub.simulateContract({ address: to, abi, functionName, args, account: from });
    const { createWalletClient } = await import("viem");
    const w = createWalletClient({ transport: http(RPC), account: from });
    const hash = await w.writeContract({ ...request, chain: null } as any);
    await pub.waitForTransactionReceipt({ hash });
  });

before(async () => {
  if (!existsSync(ANVIL)) return;
  anvil = spawn(ANVIL, ["--fork-url", MAINNET.rpc, "--port", String(PORT), "--silent"], { stdio: "ignore" });
  for (let i = 0; i < 100; i++) { try { await pub.getChainId(); ready = true; break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  if (!ready) return;
  // alice gets 3,000 real USDG on the fork and deposits it (under the 5,000 per-address cap)
  await send(USDG_POOL, USDG, ERC20, "transfer", [ALICE, parseUnits("3000", 6)]);
  await send(ALICE, USDG, ERC20, "approve", [VAULT, parseUnits("3000", 6)]);
  await send(ALICE, VAULT, V, "deposit", [parseUnits("3000", 6), ALICE]);
});
after(() => { anvil?.kill(); });

const hash = keccak256(toHex("fork test rationale"));

test("an approved decision becomes a real rebalance: plan, quote, simulate, send, recorded", { timeout: 180_000 }, async (t) => {
  if (!ready) return t.skip("no anvil or no network");
  assert.ok(Number(await pub.readContract({ address: VAULT, abi: V, functionName: "totalAssets" })) > 2_990e6);
  const plan = await planRebalance(cfg, { sells: {}, buys: { NVDA: 10, BILL: 20 } });
  assert.equal(plan.trades.length, 2);
  assert.equal(plan.targets.reduce((a, b) => a + b, 0), 10_000);
  const sim = await as(EXECUTOR, () => executeRebalance(cfg, plan, hash, { account: EXECUTOR, send: false })) as Awaited<ReturnType<typeof executeRebalance>>;
  if (sim.error?.startsWith("StalePrice")) return t.skip(`prices are stale right now (${sim.error}); run during US market hours`);
  assert.equal(sim.error, undefined);
  const res = await as(EXECUTOR, () => executeRebalance(cfg, plan, hash, { account: EXECUTOR, send: true })) as Awaited<ReturnType<typeof executeRebalance>>;
  assert.equal(res.error, undefined);
  assert.ok(Number.isInteger(res.decisionId) && res.decisionId! >= 0, `decision id ${res.decisionId}`); // the fork carries the real decisions already on mainnet
  assert.ok(res.navAfterUsd! > res.navBeforeUsd! * 0.995, `NAV ${res.navBeforeUsd} -> ${res.navAfterUsd}`);
  const nvda = await pub.readContract({ address: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC", abi: ERC20, functionName: "balanceOf", args: [VAULT] });
  assert.ok(nvda > 0n);
});

test("over the cap or from the wrong key, nothing is sent and the contract's reason is reported", { timeout: 120_000 }, async (t) => {
  if (!ready) return t.skip("no anvil or no network");
  const plan = await planRebalance(cfg, { sells: {}, buys: { MSFT: 20 } }); // 20% > the 15% cap
  const sim = await as(EXECUTOR, () => executeRebalance(cfg, plan, hash, { account: EXECUTOR, send: true })) as Awaited<ReturnType<typeof executeRebalance>>;
  assert.equal(sim.sent, false);
  assert.match(sim.error!, /ConcentrationCap|StalePrice/);
  const wrong = await executeRebalance(cfg, plan, hash, { account: ALICE, send: true });
  assert.equal(wrong.sent, false);
  assert.match(wrong.error!, /not the vault's executor/);
});
