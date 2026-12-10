// Simulated vault state and the clerks' cycle. The clerks here are scripted (no model calls):
// they read a named scenario and produce the same kind of proposal and transcript the live agents will.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ASSETS, BASE_WEIGHTS, LIMITS, SCENARIOS, type Holding } from "./data.js";
import { review, type Proposal, type Review } from "./guardrails.js";

export interface Message { clerk: string; role: string; text: string }
export interface Decision {
  logId: number;
  registryId: number | null; // set when the rebalance would be sent and recorded on chain
  day: number;
  scenario: string;
  verdict: Review["verdict"];
  applied: boolean;
  turnoverPct: number;
  navBeforeUsd: number;
  navAfterUsd: number;
  rationaleHash: string;
  transcript: Message[];
  review: Review;
  recordedAt: string; // ISO time the cycle was recorded
}

export class SimVault {
  holdings: Holding[] = ASSETS.map((a) => ({ ...a, w: BASE_WEIGHTS[a.sym] }));
  navUsd = 12_480_000;
  supply = 12_000_000;
  day = 1;
  usedTurnoverPct = 0;
  decisions: Decision[] = [];
  macro = { score: 0.5, label: "neutral", asOf: "no cycle run yet" };

  composition() {
    return this.holdings.map((h) => ({ sym: h.sym, name: h.name, kind: h.kind, sector: h.sector, weightPct: Math.round(h.w * 100) / 100, valueUsd: Math.round((h.w / 100) * this.navUsd) }));
  }


  constructor(private stateFile?: string) {
    if (stateFile && existsSync(stateFile)) {
      const st = JSON.parse(readFileSync(stateFile, "utf8"));
      Object.assign(this, { holdings: st.holdings, navUsd: st.navUsd, supply: st.supply, day: st.day, usedTurnoverPct: st.usedTurnoverPct, decisions: st.decisions, macro: st.macro });
    }
  }

  private save() {
    if (!this.stateFile) return;
    const { holdings, navUsd, supply, day, usedTurnoverPct, decisions, macro } = this;
    writeFileSync(this.stateFile, JSON.stringify({ holdings, navUsd, supply, day, usedTurnoverPct, decisions, macro }, null, 2));
  }

  newDay() { this.day++; this.usedTurnoverPct = 0; this.save(); }

  /** Re-run the Warden's review here (never trust a caller's verdict), log the cycle, and apply it if asked. */
  /** `onChain` reviews against the real vault instead of the simulated one; such cycles are logged, never applied here. */
  commit(input: { scenario: string; transcript: Message[]; proposal: Proposal; expectedSlippagePct: number; staleFeed?: string; macro?: { score: number; label: string }; apply: boolean; onChain?: { holdings: Holding[]; usedTurnoverPct: number; navUsd: number } }): Decision {
    const oc = input.onChain;
    if (oc) input = { ...input, apply: false };
    const r = review(oc ? oc.holdings : this.holdings, input.proposal, { usedTurnoverPct: oc ? oc.usedTurnoverPct : this.usedTurnoverPct, expectedSlippagePct: input.expectedSlippagePct, staleFeed: input.staleFeed });
    const transcript = [...input.transcript];
    const legs = (o: Record<string, number>) => Object.entries(o).map(([k, v]) => `${k} ${v}%`).join(", ") || "none";
    const before = oc ? oc.navUsd : this.navUsd;
    let after = before, registryId: number | null = null, applied = false;
    if (r.verdict !== "hold") {
      const traded = r.soldPct > 0 ? r.turnoverPct : Object.values(r.final.buys).reduce((a, b) => a + b, 0);
      after = Math.round(before - (traded / 100) * before * (input.expectedSlippagePct / 100) * 0.5);
      if (input.apply) {
        for (const [s, v] of Object.entries(r.final.sells)) this.holdings.find((h) => h.sym === s)!.w -= v;
        for (const [s, v] of Object.entries(r.final.buys)) this.holdings.find((h) => h.sym === s)!.w += v;
        this.usedTurnoverPct = Math.round((this.usedTurnoverPct + r.turnoverPct) * 100) / 100;
        this.navUsd = after;
        registryId = this.decisions.filter((d) => d.registryId !== null).length;
        applied = true;
        transcript.push({ clerk: "IndexVault", role: "contract (simulated)", text: `rebalance() passed every check. Sells: ${legs(r.final.sells)}. Buys: ${legs(r.final.buys)}. ${this.usedTurnoverPct}% of ${LIMITS.dailyTurnoverPct}% daily turnover used. Decision #${registryId} recorded.` });
      }
    }
    if (input.macro) this.macro = { ...input.macro, asOf: `day ${this.day}, ${input.scenario}` };
    const rationaleHash = "0x" + createHash("sha256").update(JSON.stringify({ scenario: input.scenario, day: this.day, transcript: input.transcript })).digest("hex");
    const d: Decision = { recordedAt: new Date().toISOString(), logId: this.decisions.length, registryId, day: this.day, scenario: input.scenario, verdict: r.verdict, applied, turnoverPct: r.turnoverPct, navBeforeUsd: before, navAfterUsd: input.apply ? after : before, rationaleHash, transcript, review: r };
    this.decisions.push(d);
    this.save();
    return d;
  }

  runCycle(scenarioId: string, apply: boolean): Decision {
    const sc = SCENARIOS.find((s) => s.id === scenarioId);
    if (!sc) throw new Error(`Unknown scenario "${scenarioId}". Use one of: ${SCENARIOS.map((s) => s.id).join(", ")}`);
    const r = review(this.holdings, sc.proposal, { usedTurnoverPct: this.usedTurnoverPct, expectedSlippagePct: sc.quant.expectedSlippagePct, staleFeed: sc.quant.staleFeed });
    const legs = (o: Record<string, number>) => Object.entries(o).map(([k, v]) => `${k} ${v}%`).join(", ") || "none";
    const flagged = Object.values(r.checks).filter((c) => c.status !== "pass").map((c) => c.detail).join(" ");
    const transcript: Message[] = [
      { clerk: "Almanac", role: "Macro", text: `${sc.macro.read} Risk score ${sc.macro.score} (${sc.macro.label}); bias: ${sc.macro.bias}.` },
      { clerk: "Measurer", role: "Quant", text: `${sc.quant.read} Signal: ${sc.quant.signal}. Expected impact at this size: ${sc.quant.expectedSlippagePct}%.` },
      { clerk: "Steward", role: "Portfolio Manager", text: `${sc.proposal.case} Sells: ${legs(sc.proposal.sells)}. Buys: ${legs(sc.proposal.buys)}.` },
      { clerk: "Warden", role: "Risk", text: r.verdict === "approve" ? "All checks pass. Approved as proposed." : `${r.verdict === "trim" ? "Approved with changes." : "Hold."} ${flagged}` },
      r.verdict === "hold"
        ? { clerk: "Steward", role: "Portfolio Manager", text: "Holding. Nothing is signed, so nothing reaches the chain." }
        : { clerk: "Steward", role: "Portfolio Manager", text: `Accepting the Warden's version. Sells: ${legs(r.final.sells)}. Buys: ${legs(r.final.buys)}.` },
    ];
    return this.commit({ scenario: sc.name, transcript, proposal: sc.proposal, expectedSlippagePct: sc.quant.expectedSlippagePct, staleFeed: sc.quant.staleFeed, macro: sc.macro, apply });
  }
}
