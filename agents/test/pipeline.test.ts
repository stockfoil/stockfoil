import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Llm } from "../src/llm.js";
import { ClaudeLlm } from "../src/llm.js";
import { connectVault } from "../src/mcp.js";
import { runCycle } from "../src/pipeline.js";
import { fixturePrices, indicators, rsi, suspectPrints } from "../src/sources/prices.js";
import { fetchFred } from "../src/sources/fred.js";
import { MacroReport } from "../src/clerks/almanac.js";

process.env.STOCKFOIL_LIVE_QUOTES = "0";
process.env.STOCKFOIL_NEWS = "0"; // tests never touch the network; the quote test below injects its own quoter

// A stand-in for Claude: returns canned answers per clerk, validated against the same schemas.
function fakeLlm(answers: Record<string, unknown[]>): Llm & { calls: Record<string, number> } {
  const calls: Record<string, number> = {};
  return {
    calls,
    async ask({ clerk, schema }) {
      const i = (calls[clerk] = (calls[clerk] ?? 0) + 1) - 1;
      const list = answers[clerk];
      const data = schema.parse(list[Math.min(i, list.length - 1)]);
      return { data, usage: { input: 100, output: 50 } };
    },
  };
}
const macro = { riskScore: 0.7, label: "risk-off", bias: "underweight semiconductors", toward: ["T-bills"], awayFrom: ["semiconductors"], read: "Core inflation re-accelerated.", keyFacts: ["CPILFESL +3.4% y/y (2026-11)"] };
const quant = { signals: [{ sym: "NVDA", momentum: "negative", volatility: "elevated" }], read: "Volatility rising; basket moving together." };

async function vault() {
  const dir = mkdtempSync(join(tmpdir(), "clerks-"));
  const file = join(dir, "sim.json");
  return { v: await connectVault({ env: { STOCKFOIL_STATE_FILE: file, STOCKFOIL_RPC_URL: "", STOCKFOIL_VAULT: "" } }), file };
}

test("a risk-off cycle: the Steward asks for 7%, the Warden trims to the 5% budget, the server records it", async () => {
  const { v, file } = await vault();
  try {
    const llm = fakeLlm({ Almanac: [macro], Measurer: [quant], Steward: [{ sells: [{ sym: "NVDA", pct: 4 }, { sym: "TSLA", pct: 2 }, { sym: "META", pct: 1 }], buys: [{ sym: "BILL", pct: 5.5 }, { sym: "USDG", pct: 1.5 }], case: "Rotate out of rate-sensitive names." }] });
    const steps: string[] = [];
    const out = await runCycle(llm, v, { label: "test: risk-off", apply: true, macro: null, prices: fixturePrices(), onStep: (w) => steps.push(w) });
    assert.deepEqual(steps, ["Almanac", "Measurer", "Steward", "Measurer", "Warden"]); // the second Measurer line reports the fill quotes
    assert.equal(out.decision.verdict, "trim");
    assert.equal(out.decision.turnoverPct, 5);
    assert.equal(out.decision.registryId, 0);
    assert.match(out.decision.rationaleHash, /^0x[0-9a-f]{64}$/);
    assert.match(out.decision.transcript[1].text, /NOT market data/);
    const comp = await v.call("get_index_composition");
    assert.ok(Math.abs(comp.holdings.find((h: { sym: string }) => h.sym === "NVDA").weightPct - (13.5 - 4 * 5 / 7)) < 0.02);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(saved.decisions.length, 1);
    assert.equal(saved.macro.score, 0.7);
  } finally { await v.close(); }
});

test("the Steward gets one chance to fix a proposal that doesn't balance", async () => {
  const { v } = await vault();
  try {
    const llm = fakeLlm({ Almanac: [macro], Measurer: [quant], Steward: [
      { sells: [{ sym: "NVDA", pct: 2 }], buys: [{ sym: "BILL", pct: 3 }], case: "unbalanced" },
      { sells: [{ sym: "NVDA", pct: 2 }], buys: [{ sym: "BILL", pct: 2 }], case: "balanced" },
    ] });
    const out = await runCycle(llm, v, { label: "test: repair", macro: null, prices: fixturePrices() });
    assert.equal(llm.calls.Steward, 2);
    assert.equal(out.decision.verdict, "approve");
    assert.match(out.decision.transcript[2].text, /corrected once/);
    assert.equal(out.decision.applied, false); // dry run
  } finally { await v.close(); }
});

test("a stale price holds the cycle even if the Steward proposes a trade", async () => {
  const { v } = await vault();
  try {
    const p = fixturePrices();
    // pretend it's market data ending today, so dates matter; TSLA stopped updating 40 days ago
    const now = Date.now();
    const dated = Object.fromEntries(Object.entries(p.bars).map(([k, b]) => [k, b.map((x, i) => ({ ...x, t: new Date(now - (b.length - 1 - i) * 864e5).toISOString().slice(0, 10) }))]));
    const real = { ...p, isMarketData: true, bars: { ...dated, TSLA: dated.TSLA.slice(0, -40) } };
    const llm = fakeLlm({ Almanac: [macro], Measurer: [quant], Steward: [{ sells: [{ sym: "AAPL", pct: 1 }], buys: [{ sym: "GOOGL", pct: 1 }], case: "small rotation" }] });
    const out = await runCycle(llm, v, { label: "test: stale", apply: true, macro: null, prices: real });
    assert.equal(out.decision.verdict, "hold");
    assert.equal(out.decision.checks.oracle.contractError, "StalePrice(TSLA)");
    assert.equal(out.decision.applied, false);
  } finally { await v.close(); }
});

test("ClaudeLlm surfaces a refusal and a cut-off instead of returning half an answer", async () => {
  const mk = (stop_reason: string, parsed_output: unknown = null) => ({ beta: { messages: { parse: async () => ({ stop_reason, parsed_output, stop_details: { category: "test" }, usage: { input_tokens: 1, output_tokens: 1 } }) } } });
  await assert.rejects(new ClaudeLlm(mk("refusal") as never).ask({ clerk: "Almanac", schema: MacroReport, system: "", user: "" }), /declined/);
  await assert.rejects(new ClaudeLlm(mk("max_tokens") as never).ask({ clerk: "Almanac", schema: MacroReport, system: "", user: "" }), /cut off/);
  const ok = await new ClaudeLlm(mk("end_turn", macro) as never).ask({ clerk: "Almanac", schema: MacroReport, system: "", user: "" });
  assert.equal(ok.data.riskScore, 0.7);
});

test("indicators stay in range and FRED year-over-year is computed from the 12th prior print", async () => {
  const ind = indicators(fixturePrices());
  for (const a of ind.perAsset) { assert.ok(a.rsi14 >= 0 && a.rsi14 <= 100); assert.ok(a.vol20Pct > 0); }
  assert.ok(ind.avgCorrelation60d > -1 && ind.avgCorrelation60d < 1);
  assert.equal(rsi([{ t: "", c: 1 }, ...Array.from({ length: 15 }, (_, i) => ({ t: "", c: 2 + i }))]), 100);
  const fake = (async (u: URL) => {
    const id = u.searchParams.get("series_id");
    const obs = Array.from({ length: 14 }, (_, i) => ({ date: `2026-${String(12 - i).padStart(2, "0")}-01`.replace("-00-", "-12-"), value: id === "CPILFESL" ? String(110 - i * (10 / 12)) : "4.5" }));
    return new Response(JSON.stringify({ observations: obs }));
  }) as typeof fetch;
  const fred = await fetchFred("k", fake);
  assert.equal(fred!.series.CPILFESL.yoyPct, 10);
  assert.equal(await fetchFred(undefined), null);
});

test("a failing data source is noted and the cycle carries on", async () => {
  const { v } = await vault();
  const saved = process.env.FRED_API_KEY;
  process.env.FRED_API_KEY = "bad";
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("bad key", { status: 400 })) as typeof fetch;
  try {
    const llm = fakeLlm({ Almanac: [macro], Measurer: [quant], Steward: [{ sells: [], buys: [], case: "nothing to do" }] });
    const out = await runCycle(llm, v, { label: "test: fred down", prices: fixturePrices() });
    assert.match(out.notes[0], /FRED unavailable .*HTTP 400/);
    assert.match(out.decision.transcript[1].text, /FRED unavailable/);
  } finally {
    globalThis.fetch = realFetch;
    if (saved === undefined) delete process.env.FRED_API_KEY; else process.env.FRED_API_KEY = saved;
    await v.close();
  }
});

test("a one-day spike that snaps back is flagged as a suspect print and left out of volatility", () => {
  const bars = Array.from({ length: 40 }, (_, i) => ({ t: `2026-11-${String(i + 1).padStart(2, "0")}`, c: 150 + (i % 3) }));
  bars[30] = { ...bars[30], c: 125 }; // -16%, then +30% the next day: the NVDA 20/23 Nov pattern
  assert.deepEqual(suspectPrints(bars), [bars[30].t]);
  const clean = indicators({ source: "t", isMarketData: false, bars: { NVDA: bars.map((b, i) => (i === 30 ? { ...b, c: 151 } : b)) } });
  const dirty = indicators({ source: "t", isMarketData: false, bars: { NVDA: bars } });
  assert.deepEqual(dirty.perAsset[0].suspectPrints, [bars[30].t]);
  assert.ok(Math.abs(dirty.perAsset[0].vol20Pct - clean.perAsset[0].vol20Pct) < 5, "the bad print doesn't inflate volatility");
});

test("live quotes set the slippage the Warden checks; a leg with no pool holds the cycle", async () => {
  const { v } = await vault();
  try {
    const llm = fakeLlm({ Almanac: [macro], Measurer: [quant], Steward: [{ sells: [{ sym: "JPM", pct: 1 }], buys: [{ sym: "MSFT", pct: 1 }], case: "rotate" }] });
    const quote = async (legs: { sym: string; side: "buy" | "sell"; usd: number }[]) =>
      legs.map((l) => ({ ...l, impactPct: l.sym === "JPM" ? null : 0.6, note: l.sym === "JPM" ? "no live pool" : undefined }));
    const out = await runCycle(llm, v, { label: "test: quotes", macro: null, prices: fixturePrices(), quote });
    assert.equal(out.decision.verdict, "hold");
    assert.equal(out.decision.checks.slippage.status, "fail");
    assert.match(out.decision.transcript.find((m: { clerk: string; text: string }) => m.text.startsWith("Quoted")).text, /JPM not tradable/);
  } finally { await v.close(); }
});

test("a new day resets the turnover budget before the Steward reads it, and the Steward is told what can trade", async () => {
  const { v } = await vault();
  try {
    const prompts: string[] = [];
    const base = fakeLlm({ Almanac: [macro], Measurer: [quant], Steward: [{ sells: [{ sym: "NVDA", pct: 6 }], buys: [{ sym: "BILL", pct: 6 }], case: "rotate" }] });
    const llm: Llm = { ask: async (r) => { if (r.clerk === "Steward") prompts.push(r.user); return base.ask(r); } };
    await runCycle(llm, v, { label: "day 1", apply: true, macro: null, prices: fixturePrices() });
    await runCycle(llm, v, { label: "day 2", apply: true, startNewDay: true, macro: null, prices: fixturePrices() });
    assert.match(prompts[0], /Turnover already used today: 0% of 5%/);
    assert.match(prompts[1], /Turnover already used today: 0% of 5%/);
    assert.match(prompts[1], /Not tradable: .*BRK\.B \(not tokenized/);
  } finally { await v.close(); }
});

test("a leg the pools can't fill within the limit is dropped; the rest of the proposal still goes ahead", async () => {
  const { v } = await vault();
  try {
    const llm = fakeLlm({ Almanac: [macro], Measurer: [quant], Steward: [{ sells: [{ sym: "USDG", pct: 3 }], buys: [{ sym: "AMZN", pct: 1 }, { sym: "BILL", pct: 2 }], case: "deploy cash" }] });
    const quote = async (legs: { sym: string; side: "buy" | "sell"; usd: number }[]) =>
      legs.map((l) => ({ ...l, impactPct: l.sym === "AMZN" ? 0.63 : l.sym === "USDG" ? 0 : 0.15 }));
    const out = await runCycle(llm, v, { label: "test: drop a leg", macro: null, prices: fixturePrices(), quote });
    assert.notEqual(out.decision.verdict, "hold");
    assert.deepEqual(out.decision.finalTrades.buys, { BILL: 2 });
    assert.match(out.decision.transcript.find((m: { text: string }) => m.text.startsWith("Quoted")).text, /Dropped the AMZN buy/);
  } finally { await v.close(); }
});
