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

export interface ExecRecord { mode: "plan" | "execute"; sent: boolean; txHash?: string; decisionId?: number; error?: string; at: string }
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
      turnoverPct: d.turnoverPct, navBeforeUsd: d.navBeforeUsd, navAfterUsd: d.navAfterUsd, rationaleHash: d.rationaleHash,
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
