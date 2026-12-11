// Daily candles for the landing's chart section: open, high, low, close and volume for every name the vault can hold,
// plus a few indicators computed here in code (the Measurer interprets them; it never computes them).
//   tsx src/candles.ts <out.json>
// Source: Massive (formerly Polygon) daily aggregates, delayed. Free tier is 5 calls a minute, so 429s are waited out.
import { writeFileSync } from "node:fs";

export const NAMES: Record<string, string> = {
  SPY: "500 largest US companies", QQQ: "Nasdaq-100", NVDA: "Nvidia", MSFT: "Microsoft", AAPL: "Apple", AMZN: "Amazon",
  GOOGL: "Alphabet", META: "Meta", TSLA: "Tesla", AMD: "AMD", MU: "Micron", SGOV: "US T-bills (0-3 month)",
};
type Bar = [string, number, number, number, number, number]; // date, open, high, low, close, volume

async function fetchBars(t: string, key: string, days: number): Promise<Bar[]> {
  const to = new Date(), from = new Date(Date.now() - days * 1.5 * 864e5), iso = (d: Date) => d.toISOString().slice(0, 10);
  const u = `https://api.massive.com/v2/aggs/ticker/${encodeURIComponent(t)}/range/1/day/${iso(from)}/${iso(to)}?adjusted=true&sort=asc&limit=5000&apiKey=${key}`;
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(u);
    if (r.status === 429 && attempt < 6) { await new Promise((s) => setTimeout(s, 13_000)); continue; }
    if (!r.ok) throw new Error(`Massive ${t}: HTTP ${r.status}`);
    const j = (await r.json()) as { results?: { t: number; o: number; h: number; l: number; c: number; v: number }[] };
    return (j.results ?? []).slice(-days).map((b) => [new Date(b.t).toISOString().slice(0, 10), b.o, b.h, b.l, b.c, Math.round(b.v)]);
  }
}

const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
/** The plain numbers behind the Measurer's read for one name. */
export function stats(b: Bar[]) {
  const c = b.map((x) => x[4]), last = c.at(-1)!;
  const chg = (n: number) => (c.length > n ? round((last / c[c.length - 1 - n] - 1) * 100, 1) : null);
  const r = c.slice(-15).map((x, i, a) => (i ? x - a[i - 1] : 0)).slice(1);
  const up = mean(r.map((x) => Math.max(0, x))), dn = mean(r.map((x) => Math.max(0, -x)));
  const lr = c.slice(-31).map((x, i, a) => (i ? Math.log(x / a[i - 1]) : 0)).slice(1);
  const m = mean(lr), vol = Math.sqrt(mean(lr.map((x) => (x - m) ** 2))) * Math.sqrt(252) * 100;
  const sma = (n: number) => (c.length >= n ? mean(c.slice(-n)) : null);
  const s20 = sma(20), s50 = sma(50);
  const trend = s20 && s50 ? (last > s20 && s20 > s50 ? "up" : last < s20 && s20 < s50 ? "down" : "mixed") : "mixed";
  return { last: round(last), chg1d: chg(1), chg20d: chg(20), rsi14: dn === 0 ? 100 : round(100 - 100 / (1 + up / dn), 1), vol30: round(vol, 1), sma20: s20 && round(s20), sma50: s50 && round(s50), trend };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = process.argv[2]; if (!out) { console.error("usage: tsx src/candles.ts <out.json>"); process.exit(1); }
  const key = process.env.MASSIVE_API_KEY ?? process.env.POLYGON_API_KEY;
  if (!key) { console.error("MASSIVE_API_KEY is not set."); process.exit(1); }
  const tickers: Record<string, { name: string; bars: Bar[]; stats: ReturnType<typeof stats> }> = {};
  for (const t of Object.keys(NAMES)) {
    try { const bars = await fetchBars(t, key, 180); if (bars.length > 20) tickers[t] = { name: NAMES[t], bars, stats: stats(bars) }; }
    catch (e) { console.error(`skip ${t}: ${(e as Error).message}`); }
  }
  const body = { generatedAt: new Date().toISOString(), source: "Massive (formerly Polygon) daily aggregates, delayed", tickers };
  writeFileSync(out, JSON.stringify(body));
  console.log(`candles: ${Object.keys(tickers).length} names, ${Object.values(tickers).reduce((a, x) => a + x.bars.length, 0)} bars -> ${out}`);
}
