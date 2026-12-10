// Federal Reserve Economic Data. Free key: https://fred.stlouisfed.org/docs/api/api_key.html
export interface MacroData { source: string; asOf: string; series: Record<string, { label: string; latest: string; value: number; yoyPct?: number; prev?: number }>; note?: string }

const SERIES: Record<string, { label: string; yoy?: boolean }> = {
  CPIAUCSL: { label: "CPI, all items (index)", yoy: true },
  CPILFESL: { label: "Core CPI (index)", yoy: true },
  FEDFUNDS: { label: "Effective fed funds rate (%)" },
  DGS2: { label: "2-year Treasury yield (%)" },
  DGS10: { label: "10-year Treasury yield (%)" },
  UNRATE: { label: "Unemployment rate (%)" },
};

export async function fetchFred(key = process.env.FRED_API_KEY, fetchImpl: typeof fetch = fetch): Promise<MacroData | null> {
  if (!key) return null;
  const out: MacroData = { source: "FRED (St. Louis Fed)", asOf: "", series: {} };
  for (const [id, meta] of Object.entries(SERIES)) {
    const u = new URL("https://api.stlouisfed.org/fred/series/observations");
    u.search = new URLSearchParams({ series_id: id, api_key: key, file_type: "json", sort_order: "desc", limit: "14" }).toString();
    const r = await fetchImpl(u);
    if (!r.ok) throw new Error(`FRED ${id}: HTTP ${r.status}${r.status === 400 ? " (is FRED_API_KEY a real 32-character key?)" : ""}`);
    const obs = ((await r.json()) as { observations: { date: string; value: string }[] }).observations.filter((o) => o.value !== ".");
    if (!obs.length) continue;
    const v = Number(obs[0].value);
    const entry: MacroData["series"][string] = { label: meta.label, latest: obs[0].date, value: v, prev: obs[1] ? Number(obs[1].value) : undefined };
    if (meta.yoy && obs[12]) entry.yoyPct = Math.round((v / Number(obs[12].value) - 1) * 1000) / 10;
    out.series[id] = entry;
    if (obs[0].date > out.asOf) out.asOf = obs[0].date;
  }
  return out;
}
