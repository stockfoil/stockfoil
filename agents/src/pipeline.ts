// One cycle: Almanac and Measurer read, the Steward proposes, the Warden reviews, the server records.
import type { Llm, Usage } from "./llm.js";
import { MODEL } from "./llm.js";
import type { Vault } from "./mcp.js";
import { fetchFred, type MacroData } from "./sources/fred.js";
import { fetchPolygon, fixturePrices, indicators, type PriceSet } from "./sources/prices.js";
import { almanac } from "./clerks/almanac.js";
import { measurer } from "./clerks/measurer.js";
import { steward, toRecord } from "./clerks/steward.js";
import { warden } from "./clerks/warden.js";
import { quoteLegs, tradability, type LegQuote } from "./sources/quotes.js";
import { fetchNews, type NewsSet } from "./sources/news.js";

export interface CycleOptions {
  label: string; // what prompted this cycle
  context?: string; // operator's note, e.g. a headline
  apply?: boolean; // update the simulated vault
  startNewDay?: boolean;
  expectedSlippagePct?: number; // until DEX quotes are wired in, an assumed figure (stated in the transcript)
  macro?: MacroData | null; // injected in tests; fetched from FRED otherwise
  prices?: PriceSet; // injected in tests; Polygon if a key is set, else the labelled fixture
  today?: string;
  news?: NewsSet | null; // injected in tests; Fed, SEC EDGAR and wire news otherwise (STOCKFOIL_NEWS=0 turns it off)
  quote?: typeof quoteLegs; // injected in tests; live Uniswap quotes otherwise (STOCKFOIL_LIVE_QUOTES=0 turns them off)
  onStep?: (clerk: string, text: string) => void;
}

export async function runCycle(llm: Llm, vault: Vault, o: CycleOptions) {
  const step = o.onStep ?? (() => {});
  const usage: Record<string, Usage> = {};
  const today = o.today ?? new Date().toISOString().slice(0, 10);
  let slip = o.expectedSlippagePct ?? Number(process.env.STOCKFOIL_EXPECTED_SLIPPAGE ?? 0.4);
  let slipSource = o.expectedSlippagePct !== undefined ? "given" : "assumed";

  // a data source failing must not kill the cycle: note it, carry on without it, and say so in the transcript
  const notes: string[] = [];
  if (o.startNewDay) await vault.call("advance_day"); // before the Steward reads today's turnover
  const stocks = tradability().ok.filter((s) => !s.startsWith("BILL"));
  const [macroData, prices, composition, news] = await Promise.all([
    o.macro !== undefined ? o.macro : fetchFred().catch((e: Error) => { notes.push(`FRED unavailable (${e.message}); the Almanac works without macro data.`); return null; }),
    o.prices ?? fetchPolygon().catch((e: Error) => { notes.push(`Massive unavailable (${e.message}); using the synthetic fixture.`); return null; }).then((p) => p ?? fixturePrices()),
    vault.call("get_index_composition"),
    o.news !== undefined ? Promise.resolve(o.news) : process.env.STOCKFOIL_NEWS === "0" ? Promise.resolve(null) : fetchNews(stocks).catch((e: Error) => { notes.push(`News unavailable (${e.message}).`); return null; }),
  ]);
  if (news) notes.push(...news.notes);
  for (const n of notes) step("Data", n);
  const ind = indicators(prices);
  const staleFeeds = ind.perAsset.filter((a) => a.stale).map((a) => a.sym);

  const [m, q] = await Promise.all([almanac(llm, { macro: macroData, news: news?.items, context: o.context, today }), measurer(llm, { ind })]);
  usage.Almanac = m.usage; usage.Measurer = q.usage;
  const readList = [macroData ? "FRED" : null, ...(news ? news.read.filter((r) => !r.endsWith(" 0")) : [])].filter(Boolean).join(", ");
  const macroText = `${m.data.read} Risk score ${m.data.riskScore} (${m.data.label}); bias: ${m.data.bias}.${readList ? ` Read: ${readList}.` : ""}`;
  const quantText = `${notes.length ? notes.join(" ") + " " : ""}${q.data.read} Average 60-day correlation ${ind.avgCorrelation60d}. Prices: ${ind.source}.`;
  step("Almanac", macroText); step("Measurer", quantText);

  // on a real vault only what the vault has listed can trade; a name waiting in the timelock is not tradable yet
  const tradable = tradability();
  if (composition.source?.startsWith("chain")) {
    const listed = new Set((composition.holdings as { sym: string }[]).map((h) => h.sym));
    tradable.not.push(...tradable.ok.filter((x) => !listed.has(x.split(" ")[0])).map((x) => `${x.split(" ")[0]} (not listed in the vault yet)`));
    tradable.ok = tradable.ok.filter((x) => listed.has(x.split(" ")[0]));
  }
  const s = await steward(llm, { composition, usedTurnoverPct: composition.usedTurnoverPct, macro: m.data, quant: q.data, staleFeeds, tradable });
  usage.Steward = s.usage;
  let proposal = { sells: toRecord(s.data.sells), buys: toRecord(s.data.buys) };
  const legs = (r: Record<string, number>) => Object.entries(r).map(([k, v]) => `${k} ${v}%`).join(", ") || "none";
  const stewardText = `${s.data.case} Sells: ${legs(proposal.sells)}. Buys: ${legs(proposal.buys)}.${s.repaired ? " (corrected once before review)" : ""}`;
  step("Steward", stewardText);

  // price impact of each leg, quoted on the real pools at the vault's size, against the Chainlink price
  const quoteNav = Number(process.env.STOCKFOIL_QUOTE_NAV_USD ?? (composition.source?.startsWith("chain") ? composition.navUsd : 10_000));
  const quoteLegsIn = [...Object.entries(proposal.sells).map(([sym, pct]) => ({ sym, side: "sell" as const, usd: (pct / 100) * quoteNav })),
    ...Object.entries(proposal.buys).map(([sym, pct]) => ({ sym, side: "buy" as const, usd: (pct / 100) * quoteNav }))];
  let quoteText = "";
  const useLive = o.expectedSlippagePct === undefined && (o.quote || process.env.STOCKFOIL_LIVE_QUOTES !== "0");
  if (quoteLegsIn.length && useLive) {
    try {
      const q: LegQuote[] = await (o.quote ?? quoteLegs)(quoteLegsIn);
      const limit = Number(process.env.STOCKFOIL_SLIPPAGE_LIMIT ?? 0.5);
      const bad = (x: LegQuote) => x.sym !== "USDG" && (x.impactPct === null || x.impactPct > limit);
      const dropped = q.filter(bad), kept = q.filter((x) => !bad(x) && x.sym !== "USDG");
      slipSource = "quoted";
      quoteText = `Quoted on Uniswap v3, Robinhood Chain mainnet, at a ${Math.round(quoteNav).toLocaleString("en-US")} USD vault: ` +
        q.map((x) => `${x.side} ${x.sym} ${x.impactPct === null ? `not tradable (${x.note})` : `${x.impactPct > 0 ? "-" : "+"}${Math.abs(x.impactPct)}% vs Chainlink`}`).join("; ") + ".";
      if (dropped.length && kept.length) {
        // drop only the legs the pools can't fill within the limit; the rest still goes to the Warden
        const sells = { ...proposal.sells }, buys = { ...proposal.buys };
        for (const x of dropped) {
          if (x.side === "buy") { delete buys[x.sym]; if (sells.USDG) sells.USDG = Math.max(0, Math.round((sells.USDG - proposal.buys[x.sym]) * 100) / 100); }
          else { delete sells[x.sym]; if (buys.USDG) buys.USDG = Math.max(0, Math.round((buys.USDG - proposal.sells[x.sym]) * 100) / 100); }
        }
        for (const r of [sells, buys]) for (const k of Object.keys(r)) if (!r[k]) delete r[k];
        proposal = { sells, buys };
        slip = Math.max(0, ...kept.map((x) => x.impactPct ?? 0));
        quoteText += ` Dropped ${dropped.map((x) => `the ${x.sym} ${x.side}`).join(", ")} (over the ${limit}% limit or no pool); the rest goes ahead. Worst remaining leg ${slip}%.`;
      } else {
        slip = dropped.some((x) => x.impactPct === null) ? 99 : Math.max(0, ...q.map((x) => x.impactPct ?? 0));
        quoteText += ` Worst leg ${slip === 99 ? "can't be filled on chain" : `${slip}%`}.`;
      }
    } catch (e) {
      quoteText = `Couldn't fetch on-chain quotes (${(e as Error).message.slice(0, 80)}); using the assumed ${slip}%.`;
    }
  } else if (quoteLegsIn.length) quoteText = `Expected fill vs oracle ${slipSource} at ${slip}%.`;
  if (quoteText) step("Measurer", quoteText);

  const w = await warden(vault, proposal, { expectedSlippagePct: slip, staleFeeds });
  step("Warden", w.text);

  const transcript = [
    { clerk: "Almanac", role: "Macro", text: macroText },
    { clerk: "Measurer", role: "Quant", text: quantText },
    { clerk: "Steward", role: "Portfolio Manager", text: stewardText },
    ...(quoteText ? [{ clerk: "Measurer", role: "Quant", text: quoteText }] : []),
    { clerk: "Warden", role: "Risk", text: w.text },
  ];
  if (w.review.verdict === "hold" || (!Object.keys(proposal.sells).length && !Object.keys(proposal.buys).length))
    transcript.push({ clerk: "Steward", role: "Portfolio Manager", text: "Holding. Nothing is signed, so nothing reaches the chain." });
  else transcript.push({ clerk: "Steward", role: "Portfolio Manager", text: `Accepting the Warden's version. Sells: ${legs(w.review.final.sells)}. Buys: ${legs(w.review.final.buys)}.` });

  const decision = await vault.call("record_cycle", {
    scenario: o.label, transcript, proposal, expectedSlippagePct: slip, staleFeeds,
    macro: { score: m.data.riskScore, label: m.data.label }, apply: !!o.apply, startNewDay: false,
  });
  return { decision, almanac: { report: m.data, macro: macroData, news: news?.items ?? [] }, model: MODEL, usage, notes, sources: { macro: macroData?.source ?? "none", prices: ind.source, isMarketData: ind.isMarketData } };
}

/** Only the Almanac: FRED, Fed, SEC and wire news, one model call. For the landing page's macro panel. */
export async function runAlmanac(llm: Llm, o: { context?: string; today?: string } = {}) {
  const today = o.today ?? new Date().toISOString().slice(0, 10);
  const stocks = tradability().ok.filter((s) => !s.startsWith("BILL"));
  const notes: string[] = [];
  const [macro, news] = await Promise.all([
    fetchFred().catch((e: Error) => { notes.push(`FRED unavailable (${e.message}).`); return null; }),
    fetchNews(stocks).catch((e: Error) => { notes.push(`News unavailable (${e.message}).`); return null; }),
  ]);
  const m = await almanac(llm, { macro, news: news?.items, context: o.context, today });
  return { report: m.data, macro, news: news?.items ?? [], notes: [...notes, ...(news?.notes ?? [])], usage: m.usage };
}
