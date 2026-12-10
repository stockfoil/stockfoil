import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";
import { SimVault } from "../src/sim.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function connect(sim?: SimVault) {
  const server = createServer({ chain: null, sim });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { isError: !!r.isError, text: r.content[0].text, data: r.isError ? null : JSON.parse(r.content[0].text) };
  };
  return { client, call };
}

test("lists the eight tools and four resources", async () => {
  const { client } = await connect();
  const tools = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(tools, ["advance_day", "deposit_to_vault", "get_agent_debate_logs", "get_index_composition", "record_cycle", "review_proposal", "simulate_custom_subindex", "trigger_rebalance_evaluation"].concat());
  const res = (await client.listResources()).resources.map((r) => r.uri).sort();
  assert.deepEqual(res, ["stockfoil://limits", "stockfoil://macro-risk", "stockfoil://nav", "stockfoil://weights"]);
});

test("composition sums to 100% and says it is simulated", async () => {
  const { call } = await connect();
  const { data } = await call("get_index_composition");
  assert.match(data.source, /simulation/);
  const sum = data.holdings.reduce((a: number, h: { weightPct: number }) => a + h.weightPct, 0);
  assert.ok(Math.abs(sum - 100) < 1e-9);
});

test("sub-index: exclude + tilt + stricter cap respects every limit", async () => {
  const { call } = await connect();
  const { data, isError } = await call("simulate_custom_subindex", { exclude: ["TSLA"], sectorTiltsPct: { semiconductors: 15 }, maxStockWeightPct: 12 });
  assert.equal(isError, false);
  const ws = data.weights as { sym: string; weightPct: number }[];
  assert.ok(!ws.some((w) => w.sym === "TSLA"));
  for (const w of ws.filter((w) => !["BILL", "USDG"].includes(w.sym))) assert.ok(w.weightPct <= 12 + 1e-9, `${w.sym} ${w.weightPct}`);
  assert.ok(Math.abs(ws.reduce((a, w) => a + w.weightPct, 0) - 100) < 0.05);
  assert.ok(data.activeSharePct > 0);
  const flat = await call("simulate_custom_subindex", { exclude: ["TSLA"], maxStockWeightPct: 12 });
  assert.ok(data.sectors.semiconductors > flat.data.sectors.semiconductors, "the tilt raises semiconductors");
});

test("sub-index: refuses a cap looser than the vault and unknown tickers", async () => {
  const { call } = await connect();
  const loose = await call("simulate_custom_subindex", { maxStockWeightPct: 30 });
  assert.equal(loose.isError, true);
  assert.match(loose.text, /above the vault's 15% cap/);
  const unknown = await call("simulate_custom_subindex", { include: ["XOM"] });
  assert.equal(unknown.isError, true);
  assert.match(unknown.text, /not in the basket/);
  const lowCash = await call("simulate_custom_subindex", { cashPct: 1 });
  assert.equal(lowCash.isError, true);
});

test("evaluation: chip earnings on a fresh day is trimmed at the NVDA cap", async () => {
  const { call } = await connect();
  const r = await call("trigger_rebalance_evaluation", { scenario: "chip_earnings", apply: true });
  assert.equal(r.data.verdict, "trim");
  assert.equal(r.data.checks.concentration.status, "trim");
  assert.equal(r.data.finalTrades.buys.NVDA, 1.5);
  assert.equal(r.data.finalTrades.buys.USDG, 0.5);
  const comp = await call("get_index_composition");
  assert.equal(comp.data.holdings.find((h: { sym: string }) => h.sym === "NVDA").weightPct, 15);
});

test("evaluation: hot CPI is trimmed to the 5% budget, the next trade the same day is held, a new day resets it", async () => {
  const { call } = await connect();
  const a = await call("trigger_rebalance_evaluation", { scenario: "hot_cpi", apply: true });
  assert.equal(a.data.verdict, "trim");
  assert.equal(a.data.turnoverPct, 5);
  assert.equal(a.data.checks.turnover.status, "trim");
  assert.equal(a.data.registryId, 0);
  assert.match(a.data.rationaleHash, /^0x[0-9a-f]{64}$/);
  const b = await call("trigger_rebalance_evaluation", { scenario: "chip_earnings", apply: true });
  assert.equal(b.data.verdict, "hold");
  assert.equal(b.data.checks.turnover.contractError, "DailyTurnover(used, max)");
  assert.equal(b.data.registryId, null);
  const c = await call("trigger_rebalance_evaluation", { scenario: "chip_earnings", apply: true, startNewDay: true });
  assert.equal(c.data.verdict, "approve");
  assert.equal(c.data.registryId, 1);
  assert.equal(c.data.usedTurnoverTodayPct, 3);
});

test("evaluation: thin liquidity and a stale feed are held with the contract's error", async () => {
  const { call } = await connect();
  const thin = await call("trigger_rebalance_evaluation", { scenario: "thin_liquidity" });
  assert.equal(thin.data.verdict, "hold");
  assert.equal(thin.data.checks.slippage.contractError, "Slippage(got, minOut)");
  const stale = await call("trigger_rebalance_evaluation", { scenario: "paused_feed" });
  assert.equal(stale.data.verdict, "hold");
  assert.equal(stale.data.checks.oracle.contractError, "StalePrice(TSLA)");
  assert.equal(stale.data.applied, false);
});

test("evaluation: unknown scenario is rejected by the schema", async () => {
  const { call } = await connect();
  const r = await call("trigger_rebalance_evaluation", { scenario: "moon" });
  assert.equal(r.isError, true);
});

test("debate logs return transcripts newest first", async () => {
  const { call } = await connect();
  await call("trigger_rebalance_evaluation", { scenario: "thin_liquidity" });
  await call("trigger_rebalance_evaluation", { scenario: "hot_cpi" });
  const { data } = await call("get_agent_debate_logs", { limit: 5 });
  assert.equal(data.simulatedLog.length, 2);
  assert.equal(data.simulatedLog[0].scenario, "Hot CPI print");
  assert.deepEqual(data.simulatedLog[0].transcript.slice(0, 4).map((m: { clerk: string }) => m.clerk), ["Almanac", "Measurer", "Steward", "Warden"]);
});

test("deposit refuses when no vault is configured", async () => {
  const { call } = await connect();
  const r = await call("deposit_to_vault", { amount: "100", receiver: "0x000000000000000000000000000000000000dEaD" });
  assert.equal(r.isError, true);
  assert.match(r.text, /No vault is deployed/);
});

test("resources: limits and macro risk", async () => {
  const { client, call } = await connect();
  const lim = JSON.parse(((await client.readResource({ uri: "stockfoil://limits" })).contents[0] as { text: string }).text);
  assert.equal(lim.limits.capStockPct, 15);
  assert.equal(lim.hardCeilings.maxWeightPct, 25);
  await call("trigger_rebalance_evaluation", { scenario: "hot_cpi" });
  const m = JSON.parse(((await client.readResource({ uri: "stockfoil://macro-risk" })).contents[0] as { text: string }).text);
  assert.equal(m.score, 0.71);
});

const T = [{ clerk: "Steward", role: "Portfolio Manager", text: "test" }];

test("review_proposal trims an over-cap buy and rejects unknown tickers", async () => {
  const { call } = await connect();
  const r = await call("review_proposal", { proposal: { sells: { BILL: 3 }, buys: { NVDA: 3 } }, expectedSlippagePct: 0.3 });
  assert.equal(r.data.verdict, "trim");
  assert.equal(r.data.final.buys.NVDA, 1.5);
  const bad = await call("review_proposal", { proposal: { sells: {}, buys: { XOM: 1 } }, expectedSlippagePct: 0.3 });
  assert.equal(bad.isError, true);
});

test("record_cycle re-runs the review itself: a caller can't sneak a trade past the limits", async () => {
  const { call } = await connect();
  const r = await call("record_cycle", { scenario: "agent test", transcript: T, proposal: { sells: { NVDA: 8 }, buys: { BILL: 8 } }, expectedSlippagePct: 0.2, apply: true });
  assert.equal(r.data.verdict, "trim");
  assert.equal(r.data.turnoverPct, 5); // 8% asked, 5% allowed
  const thin = await call("record_cycle", { scenario: "agent test", transcript: T, proposal: { sells: { META: 1 }, buys: { MSFT: 1 } }, expectedSlippagePct: 2.5, apply: true });
  assert.equal(thin.data.verdict, "hold");
  assert.equal(thin.data.applied, false);
});

test("state file: a second server sees the first one's decisions", async () => {
  const f = join(mkdtempSync(join(tmpdir(), "stockfoil-")), "state.json");
  const a = await connect(new SimVault(f));
  await a.call("record_cycle", { scenario: "persist", transcript: T, proposal: { sells: { BILL: 1 }, buys: { MSFT: 1 } }, expectedSlippagePct: 0.2, apply: true });
  const b = await connect(new SimVault(f));
  const logs = await b.call("get_agent_debate_logs", { limit: 5 });
  assert.equal(logs.data.simulatedLog[0].scenario, "persist");
  const comp = await b.call("get_index_composition");
  assert.equal(comp.data.holdings.find((h: { sym: string }) => h.sym === "MSFT").weightPct, 13);
});
