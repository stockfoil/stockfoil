// The Warden's review. Same rules, same order of effect as IndexVault.rebalance():
// stale price -> slippage -> concentration -> cash floor -> daily turnover.
// The contract is still the binding check; this decides what is worth signing.
import { LIMITS, capOf, type Holding } from "./data.js";

export type CheckStatus = "pass" | "trim" | "fail";
export interface Check { status: CheckStatus; detail: string; contractError?: string }
export interface Proposal { sells: Record<string, number>; buys: Record<string, number> }
export interface Review {
  verdict: "approve" | "trim" | "hold";
  checks: Record<"oracle" | "slippage" | "concentration" | "cash" | "turnover", Check>;
  final: Proposal;
  soldPct: number; // basket assets sold, before trimming
  turnoverPct: number; // what this rebalance would use
}

const r1 = (n: number) => Math.round(n * 100) / 100;

export function review(
  holdings: Holding[],
  proposal: Proposal,
  ctx: { usedTurnoverPct: number; expectedSlippagePct: number; staleFeed?: string },
): Review {
  const W = (s: string) => {
    const h = holdings.find((x) => x.sym === s);
    if (!h) throw new Error(`Unknown asset ${s}`);
    return h;
  };
  const sells = { ...proposal.sells }, buys = { ...proposal.buys };
  for (const s of [...Object.keys(sells), ...Object.keys(buys)]) W(s);
  let verdict: Review["verdict"] = "approve";
  const checks = {} as Review["checks"];

  checks.oracle = ctx.staleFeed
    ? { status: "fail", detail: `${ctx.staleFeed} price is older than ${LIMITS.maxPriceAgeH} h. snapshot() needs every listed price, so NAV can't be computed.`, contractError: `StalePrice(${ctx.staleFeed})` }
    : { status: "pass", detail: `All listed feeds fresh (≤ ${LIMITS.maxPriceAgeH} h); sequencer up.` };
  if (checks.oracle.status === "fail") verdict = "hold";

  checks.slippage = ctx.expectedSlippagePct > LIMITS.slippagePct
    ? { status: "fail", detail: `Expected impact ${ctx.expectedSlippagePct}% is over the ${LIMITS.slippagePct}% limit.`, contractError: "Slippage(got, minOut)" }
    : { status: "pass", detail: `Expected impact ${ctx.expectedSlippagePct}% (limit ${LIMITS.slippagePct}%). minOut comes from the oracle.` };
  if (checks.slippage.status === "fail") verdict = "hold";

  // concentration: clamp buys that push an asset over its cap; the excess stays in cash
  let excess = 0;
  const notes: string[] = [];
  for (const [s, b] of Object.entries(buys)) {
    const h = W(s), cap = capOf(h);
    if (cap === null) continue;
    const after = h.w + b - (sells[s] ?? 0);
    if (after > cap) { const cut = after - cap; buys[s] = b - cut; excess += cut; notes.push(`${s} would reach ${r1(after)}%; trimmed to the ${cap}% cap`); }
  }
  if (excess > 0) {
    buys.USDG = (buys.USDG ?? 0) + excess;
    checks.concentration = { status: "trim", detail: `${notes.join("; ")}. The extra ${r1(excess)}% stays in cash.`, contractError: "ConcentrationCap(token, w, cap)" };
    if (verdict === "approve") verdict = "trim";
  } else checks.concentration = { status: "pass", detail: `No stock above ${LIMITS.capStockPct}%, T-bills at most ${LIMITS.capBillPct}%.` };

  // turnover: basket assets sold today; deploying cash doesn't count
  const sold = Object.entries(sells).reduce((a, [s, v]) => a + (W(s).kind === "cash" ? 0 : v), 0);
  const left = Math.max(0, LIMITS.dailyTurnoverPct - ctx.usedTurnoverPct);
  let turnover = sold;
  if (sold > left + 1e-9) {
    if (left <= 1e-9) {
      checks.turnover = { status: "fail", detail: `Today's budget is spent (${r1(ctx.usedTurnoverPct)}% of ${LIMITS.dailyTurnoverPct}%).`, contractError: "DailyTurnover(used, max)" };
      verdict = "hold"; turnover = 0;
    } else {
      const k = left / sold;
      for (const s in sells) sells[s] *= k;
      for (const s in buys) buys[s] *= k;
      turnover = left;
      checks.turnover = { status: "trim", detail: `Sells ${r1(sold)}% but only ${r1(left)}% of today's ${LIMITS.dailyTurnoverPct}% is left; every leg scaled to ${Math.round(k * 100)}%.`, contractError: "DailyTurnover(used, max)" };
      if (verdict === "approve") verdict = "trim";
    }
  } else checks.turnover = { status: "pass", detail: `Sells ${r1(sold)}% of NAV; ${r1(left)}% of today's ${LIMITS.dailyTurnoverPct}% budget left.` };

  const cashAfter = W("USDG").w + (buys.USDG ?? 0) - (sells.USDG ?? 0);
  checks.cash = cashAfter >= LIMITS.minCashPct
    ? { status: "pass", detail: `Cash after trades ${r1(cashAfter)}% (floor ${LIMITS.minCashPct}%).` }
    : { status: "fail", detail: `Cash would fall to ${r1(cashAfter)}%, under the ${LIMITS.minCashPct}% floor.`, contractError: "CashBuffer(w, min)" };
  if (checks.cash.status === "fail") verdict = "hold";

  const round = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v > 1e-6).map(([k, v]) => [k, r1(v)]));
  return {
    verdict, checks,
    final: verdict === "hold" ? { sells: {}, buys: {} } : { sells: round(sells), buys: round(buys) },
    soldPct: r1(sold),
    turnoverPct: verdict === "hold" ? 0 : r1(turnover),
  };
}
