// Daily closes per ticker, plus indicators computed in code (the model only interprets them).
export interface Bar { t: string; c: number }
export interface PriceSet { source: string; isMarketData: boolean; bars: Record<string, Bar[]> }

// the equity names the clerks can hold (the mainnet basket; SGOV and USDG need no momentum read)
export const TICKERS = ["NVDA", "MSFT", "AAPL", "AMZN", "GOOGL", "META", "TSLA", "AMD", "MU", "SPY", "QQQ"];

/** Massive (formerly Polygon.io) daily aggregates. Free key at massive.com; free tier is 5 calls/min and delayed, we wait on 429. */
export async function fetchPolygon(key = process.env.MASSIVE_API_KEY ?? process.env.POLYGON_API_KEY, days = 120, fetchImpl: typeof fetch = fetch): Promise<PriceSet | null> {
  if (!key) return null;
  const to = new Date(), from = new Date(Date.now() - days * 1.6 * 864e5);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const bars: PriceSet["bars"] = {};
  for (const t of TICKERS) {
    const u = `https://api.massive.com/v2/aggs/ticker/${encodeURIComponent(t)}/range/1/day/${iso(from)}/${iso(to)}?adjusted=true&sort=asc&limit=5000&apiKey=${key}`;
    for (let attempt = 0; ; attempt++) {
      const r = await fetchImpl(u);
      if (r.status === 429 && attempt < 5) { await new Promise((s) => setTimeout(s, 13_000)); continue; }
      if (!r.ok) throw new Error(`Massive ${t}: HTTP ${r.status}`);
      const j = (await r.json()) as { results?: { t: number; c: number }[] };
      bars[t] = (j.results ?? []).map((b) => ({ t: new Date(b.t).toISOString().slice(0, 10), c: b.c }));
      break;
    }
  }
  return { source: "Massive (formerly Polygon) daily aggregates, delayed", isMarketData: true, bars };
}

/** Deterministic synthetic series for offline runs and tests. Not market data, and labelled as such. */
export function fixturePrices(days = 120, seed = 42): PriceSet {
  const bars: PriceSet["bars"] = {};
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; };
  const start = Date.UTC(2026, 0, 2);
  TICKERS.forEach((t, k) => {
    let p = 100 + k * 25;
    const drift = (k % 3 - 1) * 0.0015, vol = 0.012 + (k % 4) * 0.004;
    const common: number[] = [];
    bars[t] = Array.from({ length: days }, (_, i) => {
      common[i] = common[i] ?? rnd();
      p *= 1 + drift + vol * (0.6 * rnd() + 0.8 * common[i]);
      return { t: new Date(start + i * 864e5).toISOString().slice(0, 10), c: Math.round(p * 100) / 100 };
    });
  });
  return { source: "fixture (synthetic, NOT market data)", isMarketData: false, bars };
}

const rets = (b: Bar[]) => b.slice(1).map((x, i) => Math.log(x.c / b[i].c));
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };

export function rsi(b: Bar[], n = 14) {
  const r = b.slice(-n - 1).map((x, i, a) => (i ? x.c - a[i - 1].c : 0)).slice(1);
  const up = mean(r.map((x) => Math.max(0, x))), dn = mean(r.map((x) => Math.max(0, -x)));
  return dn === 0 ? 100 : Math.round((100 - 100 / (1 + up / dn)) * 10) / 10;
}

/** Day-over-day moves that snap straight back (a big move, then a large opposite move the next day) look like a
 *  bad print rather than a real price. Returns the dates of the suspect closes. */
export function suspectPrints(b: Bar[], jump = 0.10, snap = 0.08) {
  const r = rets(b), out: string[] = [];
  for (let i = 0; i < r.length - 1; i++) {
    if (Math.abs(r[i]) > jump && Math.abs(r[i + 1]) > snap && Math.sign(r[i]) !== Math.sign(r[i + 1])) out.push(b[i + 1].t);
  }
  return out;
}

export function indicators(ps: PriceSet, staleAfterDays = 4, now = Date.now()) {
  const per = Object.entries(ps.bars).map(([sym, b]) => {
    const suspect = suspectPrints(b);
    // drop the suspect close's two returns from the volatility maths, keep everything else
    const bad = new Set(suspect);
    const r = rets(b).map((x, i) => (bad.has(b[i + 1].t) || bad.has(b[i].t) ? 0 : x));
    const vol20 = sd(r.slice(-20)) * Math.sqrt(252) * 100, vol60 = sd(r.slice(-60)) * Math.sqrt(252) * 100;
    const last = b[b.length - 1];
    const ageDays = ps.isMarketData ? Math.floor((now - Date.parse(last.t)) / 864e5) : 0;
    return {
      sym, last: last.c, lastDate: last.t,
      mom20Pct: Math.round((last.c / b[b.length - 21].c - 1) * 1000) / 10,
      vol20Pct: Math.round(vol20 * 10) / 10, vol60Pct: Math.round(vol60 * 10) / 10,
      rsi14: rsi(b), stale: ageDays > staleAfterDays,
      suspectPrints: suspect,
    };
  });
  // average pairwise correlation of 60-day returns: how much the basket moves as one
  const R = Object.values(ps.bars).map((b) => rets(b).slice(-60));
  const corr = (x: number[], y: number[]) => { const mx = mean(x), my = mean(y); let n = 0, a = 0, c = 0; for (let i = 0; i < x.length; i++) { n += (x[i] - mx) * (y[i] - my); a += (x[i] - mx) ** 2; c += (y[i] - my) ** 2; } return n / Math.sqrt(a * c); };
  const pairs: number[] = [];
  for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) pairs.push(corr(R[i], R[j]));
  return { source: ps.source, isMarketData: ps.isMarketData, perAsset: per, avgCorrelation60d: Math.round(mean(pairs) * 100) / 100 };
}
