// What the Almanac reads besides FRED: official releases first, wire news second. Every item keeps its source, date
// and link so the public log can show what the clerk saw. All of it is untrusted text: it is shortened, stripped of
// control characters, and handed to the model as data, never as instructions.

export interface NewsItem { source: string; date: string; title: string; url: string; ticker?: string; detail?: string }
export interface NewsSet { items: NewsItem[]; read: string[]; notes: string[] }

const UA = "Stockfoil Index clerks (stockfoil.org)";
const clean = (s: string, n = 220) => s.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const daysAgo = (d: number) => Date.now() - d * 86_400_000;
const unxml = (s: string) => s.replace(/<!\[CDATA\[(.*?)\]\]>/gs, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

const FED_RELEVANT = /FOMC|monetary|economic projections|minutes|discount rate|interest|balance sheet|Beige Book|stress test|capital|inflation|Chair|liquidity|emergency/i;

/** Federal Reserve press releases (FOMC statements, projections, rules), last `days` days. */
export async function fetchFed(days = 10, f: typeof fetch = fetch): Promise<NewsItem[]> {
  const r = await f("https://www.federalreserve.gov/feeds/press_all.xml", { headers: { "user-agent": UA } });
  if (!r.ok) throw new Error(`Fed feed ${r.status}`);
  const xml = await r.text(), out: NewsItem[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const g = (t: string) => unxml((m[1].match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) || [])[1] || "");
    const when = Date.parse(g("pubDate"));
    if (!when || when < daysAgo(days)) continue;
    if (!FED_RELEVANT.test(g("title"))) continue; // skip bank-merger approvals and the like
    out.push({ source: "Federal Reserve", date: new Date(when).toISOString().slice(0, 10), title: clean(g("title")), url: clean(g("link"), 300) });
  }
  // an FOMC statement's title says nothing; read the decision sentence from the statement itself
  for (const it of out.filter((x) => /FOMC statement/i.test(x.title)).slice(0, 1)) {
    try {
      const html = await (await f(it.url, { headers: { "user-agent": UA } })).text();
      const text = unxml(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
      const sents = text.split(/(?<=[.])\s+/).filter((x) => /target range|federal funds rate|voting against|dissent/i.test(x)).slice(0, 3);
      if (sents.length) it.detail = clean(sents.join(" ").replace(/^.*?(?=The (Federal Open Market )?Committee)/, ""), 600);
    } catch { /* title only */ }
  }
  return out.slice(0, 8);
}

// 8-K item codes worth telling a macro clerk about
const ITEMS: Record<string, string> = { "1.01": "material agreement", "1.03": "bankruptcy", "2.01": "acquisition or sale", "2.02": "results (earnings release)", "2.05": "restructuring", "2.06": "impairment", "3.01": "delisting notice", "4.02": "restatement", "5.02": "executive change", "7.01": "Reg FD disclosure", "8.01": "other event" };

/** SEC EDGAR filings that move a company: 8-K (with what it is about), 10-Q, 10-K; last `days` days, per ticker. */
export async function fetchSec(tickers: string[], days = 14, f: typeof fetch = fetch): Promise<NewsItem[]> {
  const map = await (await f("https://www.sec.gov/files/company_tickers.json", { headers: { "user-agent": UA } })).json() as Record<string, { cik_str: number; ticker: string }>;
  const cik = Object.fromEntries(Object.values(map).map((x) => [x.ticker, String(x.cik_str).padStart(10, "0")]));
  const out: NewsItem[] = [];
  for (const t of tickers) {
    const c = cik[t]; if (!c) continue;
    const r = await f(`https://data.sec.gov/submissions/CIK${c}.json`, { headers: { "user-agent": UA } });
    if (!r.ok) continue;
    const rec = (await r.json() as { filings: { recent: Record<string, string[]> } }).filings.recent;
    for (let i = 0; i < Math.min(40, rec.form.length); i++) {
      const form = rec.form[i];
      if (!["8-K", "10-Q", "10-K", "6-K"].includes(form) || Date.parse(rec.filingDate[i]) < daysAgo(days)) continue;
      const items = (rec.items?.[i] || "").split(",").map((x) => ITEMS[x.trim()]).filter(Boolean);
      const what = form === "8-K" ? (items.length ? items.join(", ") : "current report") : form === "10-Q" ? "quarterly report" : form === "10-K" ? "annual report" : "foreign issuer report";
      const acc = rec.accessionNumber[i].replace(/-/g, "");
      out.push({ source: "SEC EDGAR", ticker: t, date: rec.filingDate[i], title: `${t} filed ${form}: ${what}`, url: `https://www.sec.gov/Archives/edgar/data/${Number(c)}/${acc}/${rec.primaryDocument[i]}` });
    }
    await new Promise((res) => setTimeout(res, 120)); // SEC asks for at most 10 requests a second
  }
  return out;
}

// wire services and company press releases only; opinion sites are left out
const WIRES = (process.env.STOCKFOIL_NEWS_PUBLISHERS ?? "GlobeNewswire Inc.,PR Newswire,Business Wire,Reuters,Associated Press,Benzinga").split(",").map((s) => s.trim());
const SPAM = /investigat|class action|lawsuit|law firm|shareholder alert|\bALERT\b|deadline|rosen|pomerantz|bragar|levi & korsinsky/i;

/** Massive (Polygon) ticker news from wire publishers, last `days` days. */
export async function fetchWireNews(tickers: string[], days = 3, key = process.env.MASSIVE_API_KEY ?? process.env.POLYGON_API_KEY, f: typeof fetch = fetch): Promise<NewsItem[]> {
  if (!key) return [];
  const u = new URL("https://api.massive.com/v2/reference/news");
  u.search = new URLSearchParams({ "ticker.any_of": tickers.join(","), "published_utc.gte": new Date(daysAgo(days)).toISOString().slice(0, 10), limit: "100", order: "desc", apiKey: key }).toString();
  const r = await f(u); if (!r.ok) throw new Error(`Massive news ${r.status}`);
  const d = await r.json() as { results?: { publisher: { name: string }; published_utc: string; title: string; article_url: string; tickers: string[] }[] };
  // the API's ticker filter is loose: keep only items tagged with a basket ticker
  return (d.results ?? []).filter((x) => WIRES.includes(x.publisher.name) && !SPAM.test(x.title) && (x.tickers || []).some((t) => tickers.includes(t))).slice(0, 8)
    .map((x) => ({ source: x.publisher.name, date: x.published_utc.slice(0, 10), title: clean(x.title), url: clean(x.article_url, 300), ticker: x.tickers.find((t) => tickers.includes(t)) }));
}

/** Everything the Almanac reads besides FRED. A source that fails is noted, never fatal. */
export async function fetchNews(tickers: string[], f: typeof fetch = fetch): Promise<NewsSet> {
  const notes: string[] = [], read: string[] = [];
  const [fed, sec, wire] = await Promise.all([
    fetchFed(10, f).catch((e: Error) => { notes.push(`Fed releases unavailable (${e.message}).`); return []; }),
    fetchSec(tickers, 14, f).catch((e: Error) => { notes.push(`SEC EDGAR unavailable (${e.message}).`); return []; }),
    fetchWireNews(tickers, 3, undefined, f).catch((e: Error) => { notes.push(`Wire news unavailable (${e.message}).`); return []; }),
  ]);
  read.push(`Fed ${fed.length}`, `SEC ${sec.length}`, `wire ${wire.length}`);
  return { items: [...fed, ...sec.slice(0, 12), ...wire], read, notes };
}
