import * as z from "zod/v4";
import type { Llm, Usage } from "../llm.js";
import type { MacroReport } from "./almanac.js";
import type { QuantReport } from "./measurer.js";

export const ProposalOut = z.object({
  sells: z.array(z.object({ sym: z.string(), pct: z.number().describe("% of NAV") })),
  buys: z.array(z.object({ sym: z.string(), pct: z.number().describe("% of NAV; USDG = cash, BILL = T-bills") })),
  case: z.string().describe("Why, in two or three sentences, citing the Almanac and the Measurer"),
});
export type ProposalOut = z.infer<typeof ProposalOut>;

const SYSTEM = `You are the Steward, the portfolio manager of Stockfoil Index. You propose trades; you never sign anything the Warden hasn't reviewed, and the vault contract re-checks every limit.
Limits you must respect (the vault reverts otherwise): no stock above 15% of NAV, index funds (SPY, QQQ) at most 25% each, T-bills (BILL) at most 25%, cash (USDG) at least 2%, at most 5% of NAV in basket assets sold per UTC day (deploying cash doesn't count), fills within 0.5% of the oracle.
Rules for your proposal:
- Total sells must equal total buys (USDG counts as a buy when you raise cash, and as a sell when you spend it).
- Only use tickers that are in the holdings. Never sell more of an asset than the vault holds.
- Respect the turnover already used today. If nothing is worth doing, return empty sells and buys and say why.
- Prefer small, explainable moves. A stale price for any listed asset means the vault can't trade at all today: propose nothing.
- Only buy or sell assets that are tradable on chain (listed in the message). Others can't be filled; leave them as they are.`;

export function toRecord(xs: { sym: string; pct: number }[]) {
  const o: Record<string, number> = {};
  for (const x of xs) if (x.pct > 0) o[x.sym.toUpperCase()] = Math.round(((o[x.sym.toUpperCase()] ?? 0) + x.pct) * 100) / 100;
  return o;
}

/** Problems the contract or the server would reject anyway; caught here so the Steward can fix them once. */
export function validate(p: ProposalOut, holdings: { sym: string; weightPct: number }[]): string[] {
  const errs: string[] = [];
  const known = new Map(holdings.map((h) => [h.sym, h.weightPct]));
  const sells = toRecord(p.sells), buys = toRecord(p.buys);
  for (const s of [...Object.keys(sells), ...Object.keys(buys)]) if (!known.has(s)) errs.push(`${s} is not in the holdings`);
  for (const [s, v] of Object.entries(sells)) if (known.has(s) && v > known.get(s)! + 1e-9) errs.push(`sells ${v}% of ${s} but the vault holds ${known.get(s)}%`);
  const ts = Object.values(sells).reduce((a, b) => a + b, 0), tb = Object.values(buys).reduce((a, b) => a + b, 0);
  if (Math.abs(ts - tb) > 0.05) errs.push(`sells total ${ts.toFixed(2)}% but buys total ${tb.toFixed(2)}%; they must match`);
  return errs;
}

export async function steward(llm: Llm, input: { composition: unknown; usedTurnoverPct: number; macro: MacroReport; quant: QuantReport; staleFeeds: string[]; tradable?: { ok: string[]; not: string[] } }) {
  const holdings = (input.composition as { holdings: { sym: string; weightPct: number }[] }).holdings;
  const base = [
    `Holdings now:\n${JSON.stringify(holdings, null, 2)}`,
    `Turnover already used today: ${input.usedTurnoverPct}% of 5%.`,
    `Stale feeds: ${input.staleFeeds.length ? input.staleFeeds.join(", ") : "none"}.`,
    input.tradable ? `Tradable on chain now: ${input.tradable.ok.join(", ")}. Not tradable: ${input.tradable.not.join(", ")}.` : "",
    `Almanac's report:\n${JSON.stringify(input.macro, null, 2)}`,
    `Measurer's report:\n${JSON.stringify(input.quant, null, 2)}`,
  ].join("\n\n");
  const usage: Usage = { input: 0, output: 0 };
  let user = base;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await llm.ask({ clerk: "Steward", schema: ProposalOut, system: SYSTEM, user, effort: "high" });
    usage.input += r.usage.input; usage.output += r.usage.output;
    const errs = validate(r.data, holdings);
    if (!errs.length) return { data: r.data, usage, repaired: attempt > 0 };
    user = `${base}\n\nYour previous proposal was rejected before review:\n- ${errs.join("\n- ")}\nPrevious proposal: ${JSON.stringify(r.data)}\nFix it.`;
  }
  return { data: { sells: [], buys: [], case: "The Steward couldn't produce a valid proposal after one correction, so it proposes nothing this cycle." }, usage, repaired: true };
}
