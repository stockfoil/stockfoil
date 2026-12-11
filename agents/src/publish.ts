// Turns the clerks' decision log into a small public JSON the site can show. Only what the transcript and the
// vault simulation already say goes out: no keys, no prompts, no token counts.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

interface StateFile {
  holdings: { sym: string; w: number }[];
  navUsd: number; supply: number; day: number; usedTurnoverPct: number;
  macro: { score: number; label: string; asOf: string };
  decisions: {
    logId: number; registryId: number | null; day: number; scenario: string; verdict: string; applied: boolean;
    turnoverPct: number; navBeforeUsd: number; navAfterUsd: number; rationaleHash: string;
    transcript: { clerk: string; role: string; text: string }[];
    review: { checks: Record<string, { status: string; detail: string; contractError?: string }>; final: { sells: Record<string, number>; buys: Record<string, number> } };
    recordedAt?: string;
  }[];
}

export interface ExecRecord { mode: "plan" | "execute"; sent: boolean; txHash?: string; decisionId?: number; error?: string; at: string; navBeforeUsd?: number; navAfterUsd?: number }
export interface OnChainOpts { source: string; vault: unknown; execs: Record<number, ExecRecord>; explorer: string }

export function publicLog(stateFile: string, limit = 20, chain?: OnChainOpts) {
  const st = JSON.parse(readFileSync(stateFile, "utf8")) as StateFile;
  const execLine = (id: number) => {
    const e = chain?.execs[id];
    if (!e) return [];
    const text = e.sent ? `rebalance() sent on chain: ${chain!.explorer}/tx/${e.txHash}${e.decisionId != null ? `, decision #${e.decisionId} in the registry` : ""}.`
      : e.error ? `Not sent: ${e.error}` : "Simulated from the executor and passed. Not sent (plan mode).";
    return [{ clerk: "IndexVault", role: "contract (mainnet)", text }];
  };
  return {
    source: chain?.source ?? "Stockfoil clerks on the Claude API, applied to the simulated vault (nothing is on chain yet)",
    generatedAt: new Date().toISOString(),
    vault: chain?.vault ?? {
      navUsd: st.navUsd, navPerShare: Math.round((st.navUsd / st.supply) * 10_000) / 10_000, day: st.day,
      usedTurnoverPct: st.usedTurnoverPct, macro: st.macro,
      weights: st.holdings.map((h) => ({ sym: h.sym, weightPct: Math.round(h.w * 100) / 100 })),
    },
    cycles: st.decisions.slice(-limit).reverse().map((d) => ({
      id: d.logId, registryId: chain ? chain.execs[d.logId]?.decisionId ?? null : d.registryId, day: d.day, label: d.scenario, verdict: d.verdict,
      applied: chain ? !!chain.execs[d.logId]?.sent : d.applied,
      turnoverPct: d.turnoverPct, rationaleHash: d.rationaleHash,
      // on chain, the NAV the contract itself read before and after the rebalance; otherwise the simulated vault's
      navBeforeUsd: chain?.execs[d.logId]?.navBeforeUsd ?? d.navBeforeUsd, navAfterUsd: chain?.execs[d.logId]?.navAfterUsd ?? d.navAfterUsd,
      txHash: chain?.execs[d.logId]?.sent ? chain.execs[d.logId].txHash ?? null : null,
      txUrl: chain?.execs[d.logId]?.sent && chain.execs[d.logId].txHash ? `${chain.explorer}/tx/${chain.execs[d.logId].txHash}` : null,
      recordedAt: d.recordedAt ?? null,
      transcript: [...d.transcript, ...execLine(d.logId)],
      checks: Object.fromEntries(Object.entries(d.review.checks).map(([k, c]) => [k, { status: c.status, detail: c.detail, contractError: c.contractError ?? null }])),
      trades: d.review.final,
    })),
  };
}

export function writePublicLog(stateFile: string, outFile: string, chain?: OnChainOpts) {
  mkdirSync(dirname(outFile), { recursive: true });
  const log = publicLog(stateFile, 20, chain);
  writeFileSync(outFile, JSON.stringify(log, null, 2) + "\n");
  return log.cycles.length;
}

/** The Almanac's public panel: its lean, its read, the FRED numbers and every outside item it was given, with links. */
export function writeAlmanac(outFile: string, a: { report: { riskScore: number; label: string; bias: string; read: string; keyFacts: string[]; toward?: string[]; awayFrom?: string[] }; macro: { source: string; asOf: string; series: Record<string, { label: string; latest: string; value: number; yoyPct?: number }> } | null; news: { source: string; date: string; title: string; url: string; ticker?: string; detail?: string }[] }, model: string) {
  mkdirSync(dirname(outFile), { recursive: true });
  const safeUrl = (u: string) => (/^https:\/\//.test(u) ? u : null);
  const out = {
    generatedAt: new Date().toISOString(), model,
    lean: a.report.riskScore <= 0.4 ? "bullish" : a.report.riskScore >= 0.6 ? "bearish" : "neutral",
    riskScore: a.report.riskScore, label: a.report.label, bias: a.report.bias, toward: a.report.toward ?? [], awayFrom: a.report.awayFrom ?? [], read: a.report.read, keyFacts: a.report.keyFacts,
    macro: a.macro ? { source: a.macro.source, series: Object.entries(a.macro.series).map(([id, x]) => ({ id, label: x.label, date: x.latest, value: x.value, yoyPct: x.yoyPct ?? null })) } : null,
    news: a.news.map((n) => ({ source: n.source, date: n.date, title: n.title, ticker: n.ticker ?? null, detail: n.detail ?? null, url: safeUrl(n.url) })),
  };
  writeFileSync(outFile, JSON.stringify(out, null, 2) + "\n");
  return out;
}
