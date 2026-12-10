// Custom sub-index views. A sub-index is a set of weights computed from the shared basket; it does not
// create a separate vault or move funds. Every deposit still goes into the one IndexVault.
import { ASSETS, HARD_CEILINGS, LIMITS, SECTORS, type Holding } from "./data.js";

export interface SubIndexSpec {
  include?: string[]; // only these stocks (default: all ten)
  exclude?: string[]; // drop these stocks
  excludeSectors?: string[];
  sectorTiltsPct?: Record<string, number>; // e.g. { semiconductors: 15 } = +15% relative weight
  maxStockWeightPct?: number; // per-stock cap, at most the vault's cap
  billPct?: number; // T-bill sleeve
  cashPct?: number; // cash sleeve, at least the floor
}

export class SpecError extends Error {}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function buildSubIndex(base: Holding[], spec: SubIndexSpec) {
  const up = (xs?: string[]) => (xs ?? []).map((s) => s.toUpperCase());
  const known = new Set(ASSETS.filter((a) => a.kind === "stock").map((a) => a.sym));
  for (const s of [...up(spec.include), ...up(spec.exclude)]) if (!known.has(s)) throw new SpecError(`${s} is not in the basket. Stocks: ${[...known].join(", ")}`);
  for (const s of [...(spec.excludeSectors ?? []), ...Object.keys(spec.sectorTiltsPct ?? {})]) if (!SECTORS.includes(s)) throw new SpecError(`Unknown sector "${s}". Sectors: ${SECTORS.join(", ")}`);

  const cap = spec.maxStockWeightPct ?? LIMITS.capStockPct;
  if (cap > LIMITS.capStockPct) throw new SpecError(`maxStockWeightPct ${cap}% is above the vault's ${LIMITS.capStockPct}% cap (hard ceiling ${HARD_CEILINGS.maxWeightPct}%). A sub-index can be stricter than the vault, never looser.`);
  if (cap <= 0) throw new SpecError("maxStockWeightPct must be above 0.");
  const bill = spec.billPct ?? base.find((h) => h.sym === "BILL")!.w;
  const cash = spec.cashPct ?? base.find((h) => h.sym === "USDG")!.w;
  if (bill < 0 || bill > LIMITS.capBillPct) throw new SpecError(`billPct must be between 0 and ${LIMITS.capBillPct}%.`);
  if (cash < LIMITS.minCashPct) throw new SpecError(`cashPct must be at least ${LIMITS.minCashPct}% (the vault's cash floor).`);
  const sleeve = 100 - bill - cash;
  if (sleeve <= 0) throw new SpecError("billPct + cashPct leave nothing for stocks.");

  const inc = up(spec.include), exc = new Set(up(spec.exclude));
  let stocks = base.filter((h) => h.kind === "stock")
    .filter((h) => (inc.length ? inc.includes(h.sym) : true))
    .filter((h) => !exc.has(h.sym) && !(spec.excludeSectors ?? []).includes(h.sector))
    .map((h) => ({ ...h, w: h.w * (1 + (spec.sectorTiltsPct?.[h.sector] ?? 0) / 100) }));
  if (stocks.some((h) => h.w < 0)) throw new SpecError("A sector tilt below -100% would make a weight negative.");
  stocks = stocks.filter((h) => h.w > 0);
  if (!stocks.length) throw new SpecError("No stocks left after the filters.");

  // scale to the sleeve, then water-fill: clamp at the cap and spread the excess over the rest
  let left = stocks.map((h) => h.sym), budget = sleeve;
  const out: Record<string, number> = {};
  for (let guard = 0; guard < 20 && left.length; guard++) {
    const tot = left.reduce((a, s) => a + stocks.find((h) => h.sym === s)!.w, 0);
    const over = left.filter((s) => (stocks.find((h) => h.sym === s)!.w / tot) * budget > cap);
    if (!over.length) { for (const s of left) out[s] = (stocks.find((h) => h.sym === s)!.w / tot) * budget; left = []; break; }
    for (const s of over) { out[s] = cap; budget -= cap; }
    left = left.filter((s) => !over.includes(s));
  }
  const stockSum = Object.values(out).reduce((a, b) => a + b, 0);
  const extraCash = Math.max(0, sleeve - stockSum); // when every stock hits the cap, the rest stays in cash

  const weights = [
    ...stocks.map((h) => ({ sym: h.sym, sector: h.sector, weightPct: r2(out[h.sym] ?? 0) })).sort((a, b) => b.weightPct - a.weightPct),
    { sym: "BILL", sector: "treasuries", weightPct: r2(bill) },
    { sym: "USDG", sector: "cash", weightPct: r2(cash + extraCash) },
  ];
  const baseMap = Object.fromEntries(base.map((h) => [h.sym, h.w]));
  const activeShare = r2(ASSETS.reduce((a, x) => a + Math.abs((weights.find((w) => w.sym === x.sym)?.weightPct ?? 0) - baseMap[x.sym]), 0) / 2);
  const sectorOf = (ws: { sector: string; weightPct: number }[]) => {
    const m: Record<string, number> = {};
    for (const w of ws) m[w.sector] = r2((m[w.sector] ?? 0) + w.weightPct);
    return m;
  };
  const warnings: string[] = [];
  if (extraCash > 0.01) warnings.push(`Every remaining stock hit the ${cap}% cap; ${r2(extraCash)}% stays in cash.`);
  if (stocks.length < 4) warnings.push(`Only ${stocks.length} stocks: this view is concentrated.`);
  return {
    weights,
    sectors: sectorOf(weights),
    baseSectors: sectorOf(base.map((h) => ({ sector: h.sector, weightPct: h.w }))),
    activeSharePct: activeShare,
    warnings,
    note: "A view computed from the shared basket. It does not create a separate vault or move funds; deposits all go into the one IndexVault.",
  };
}
