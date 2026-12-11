/* Build your index: weights under the vault's laws (stocks <= 15%, SPY/QQQ/SGOV <= 25%, cash >= 2%), then a
   buy-and-hold run over the real daily closes in data/candles.json, next to SPY. */
(() => {
  const $ = (id) => document.getElementById(id);
  const NAMES = ["SPY", "QQQ", "NVDA", "MSFT", "AAPL", "AMZN", "GOOGL", "META", "TSLA", "AMD", "MU", "SGOV", "USDG"];
  const CAP = (s) => (s === "SPY" || s === "QQQ" || s === "SGOV" ? 25 : s === "USDG" ? 100 : 15), MIN_CASH = 2;
  const PRESETS = {
    equal: Object.fromEntries(NAMES.map((s) => [s, s === "USDG" ? 2 : 8])),
    chips: { NVDA: 15, AMD: 15, MU: 15, MSFT: 10, QQQ: 25, SPY: 10, USDG: 10 },
    defensive: { SGOV: 25, SPY: 25, MSFT: 10, AAPL: 10, GOOGL: 10, USDG: 20 },
    index: { SPY: 25, QQQ: 25, SGOV: 25, USDG: 25 },
  };
  let D = null, raw = {}, n = 999, cv = $("bdCanvas"), ctx = cv.getContext("2d");
  const fmt = (x, d = 1) => (x > 0 ? "+" : "") + x.toFixed(d) + "%";

  // the laws: cap each name, cash at least 2%, whatever a cap cuts off goes to cash (as in the vault)
  function lawful(w) {
    const tot = Object.values(w).reduce((a, b) => a + b, 0) || 1, out = {}, hits = [];
    for (const s of NAMES) { const v = ((w[s] || 0) / tot) * 100; if (s !== "USDG" && v > CAP(s) + 1e-9) { hits.push(`${s} cut to ${CAP(s)}%`); out[s] = CAP(s); } else out[s] = v; }
    const used = NAMES.filter((s) => s !== "USDG").reduce((a, s) => a + out[s], 0);
    out.USDG = Math.max(100 - used, 0);
    if (out.USDG < MIN_CASH) { const k = (100 - MIN_CASH) / used; NAMES.forEach((s) => { if (s !== "USDG") out[s] *= k; }); out.USDG = MIN_CASH; hits.push(`cash kept at ${MIN_CASH}%`); }
    return { w: out, hits };
  }

  function list() {
    $("bdList").innerHTML = NAMES.map((s) => { const t = D.tickers[s], nm = s === "USDG" ? "Cash (USDG)" : t ? t.name : s;
      return `<label class="bd-item"><span class="bd-sym">${s}</span><span class="bd-nm">${nm}<small>max ${s === "USDG" ? "—" : CAP(s) + "%"}</small></span><input type="range" min="0" max="40" step="1" value="${raw[s] || 0}" data-s="${s}" aria-label="${s} weight"><output data-o="${s}">0%</output></label>`; }).join("");
    $("bdList").querySelectorAll("input").forEach((el) => el.addEventListener("input", () => { raw[el.dataset.s] = Number(el.value); document.querySelectorAll(".bd-presets button").forEach((b) => b.classList.remove("on")); calc(); }));
  }
  function preset(p) {
    if (p === "clerks") { raw = {}; (window.__vault?.holdings || []).forEach((h) => { raw[h.sym] = h.weightPct; }); if (!Object.keys(raw).length) raw = { SPY: 10, SGOV: 25, USDG: 65 }; }
    else raw = { ...PRESETS[p] };
    document.querySelectorAll(".bd-presets button").forEach((b) => b.classList.toggle("on", b.dataset.p === p));
    $("bdList").querySelectorAll("input").forEach((el) => { el.value = raw[el.dataset.s] || 0; });
    calc();
  }

  function series(w) {
    const spy = D.tickers.SPY.bars, len = Math.min(n, spy.length), dates = spy.slice(-len).map((b) => b[0]);
    const closeOn = (s) => { const m = new Map(D.tickers[s].bars.map((b) => [b[0], b[4]])); let last = null; return dates.map((d) => (last = m.get(d) ?? last)); };
    const path = dates.map(() => 0);
    for (const s of NAMES) { const ws = w[s] / 100; if (!ws) continue;
      if (s === "USDG") { path.forEach((_, i) => { path[i] += ws; }); continue; }
      const c = closeOn(s), c0 = c.find((x) => x != null); c.forEach((x, i) => { path[i] += ws * ((x ?? c0) / c0); }); }
    const sp = closeOn("SPY"), s0 = sp[0];
    return { dates, me: path, spy: sp.map((x) => x / s0) };
  }
  function stats(p) {
    let peak = p[0], dd = 0; p.forEach((x) => { peak = Math.max(peak, x); dd = Math.min(dd, x / peak - 1); });
    const r = p.slice(1).map((x, i) => Math.log(x / p[i])), m = r.reduce((a, b) => a + b, 0) / r.length;
    const vol = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / r.length) * Math.sqrt(252) * 100;
    return { ret: (p.at(-1) / p[0] - 1) * 100, dd: dd * 100, vol };
  }

  function draw(sr) {
    const r = cv.parentElement.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1); cv.width = r.width * dpr; cv.height = r.height * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = r.width, H = r.height, padR = 52, all = [...sr.me, ...sr.spy], lo = Math.min(...all) * .995, hi = Math.max(...all) * 1.005;
    const x = (i) => (i / (sr.dates.length - 1)) * (W - padR), y = (v) => 8 + (1 - (v - lo) / (hi - lo)) * (H - 30);
    ctx.clearRect(0, 0, W, H); ctx.font = "11px 'Space Mono', monospace"; ctx.fillStyle = "#8a8a86"; ctx.textBaseline = "middle";
    for (let i = 0; i <= 4; i++) { const v = lo + (hi - lo) * i / 4; ctx.strokeStyle = "#efefec"; ctx.beginPath(); ctx.moveTo(0, y(v)); ctx.lineTo(W - padR, y(v)); ctx.stroke(); ctx.fillText(fmt((v - 1) * 100, 0), W - padR + 6, y(v)); }
    ctx.strokeStyle = "#cfcfca"; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(0, y(1)); ctx.lineTo(W - padR, y(1)); ctx.stroke(); ctx.setLineDash([]);
    for (const [k, col, w] of [["spy", "#b9b9b3", 2], ["me", "#111", 2.5]]) { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.beginPath(); sr[k].forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)))); ctx.stroke(); }
    ctx.textAlign = "center"; ctx.textBaseline = "alphabetic"; let lm = "";
    sr.dates.forEach((d, i) => { const m = d.slice(0, 7); if (m !== lm && i > 2) ctx.fillText(new Date(d + "T00:00:00Z").toLocaleString("en-US", { month: "short", timeZone: "UTC" }), x(i), H - 4); lm = m; });
    ctx.textAlign = "left";
  }

  let last = null;
  function calc() {
    if (!D) return;
    const { w, hits } = lawful(raw); last = w;
    NAMES.forEach((s) => { const o = document.querySelector(`output[data-o="${s}"]`); if (o) o.textContent = w[s].toFixed(w[s] < 10 ? 1 : 0) + "%"; });
    $("bdLaws").textContent = hits.length ? `The laws applied: ${hits.join(", ")}. What a cap cuts off goes to cash, as in the vault.` : "Within every law: no stock above 15%, SPY, QQQ and T-bills at most 25% each, cash at least 2%.";
    const sr = series(w), me = stats(sr.me), sp = stats(sr.spy);
    $("bdRet").textContent = fmt(me.ret); $("bdRet").className = me.ret >= 0 ? "up" : "dn";
    $("bdSpy").textContent = fmt(sp.ret); $("bdDd").textContent = me.dd.toFixed(1) + "%"; $("bdVol").textContent = me.vol.toFixed(1) + "%";
    $("bdWhen").textContent = `· ${sr.dates[0]} to ${sr.dates.at(-1)}`;
    $("bdAlloc").innerHTML = NAMES.filter((s) => w[s] > 0.05).sort((a, b) => w[b] - w[a]).map((s) => `<span style="flex:${w[s]}" title="${s} ${w[s].toFixed(1)}%"><b>${s}</b> ${w[s].toFixed(0)}%</span>`).join("");
    const args = NAMES.filter((s) => w[s] > 0.05).map((s) => `${s}: ${w[s].toFixed(1)}`).join(", ");
    $("bdCmd").textContent = `npx -y stockfoil-mcp  →  simulate_custom_subindex { ${args} }`;
    draw(sr);
  }

  document.querySelectorAll(".bd-presets button").forEach((b) => b.addEventListener("click", () => preset(b.dataset.p)));
  document.querySelectorAll(".bd-range button").forEach((b) => b.addEventListener("click", () => { n = Number(b.dataset.n); document.querySelectorAll(".bd-range button").forEach((x) => x.classList.toggle("on", x === b)); calc(); }));
  if ("ResizeObserver" in window) new ResizeObserver(() => last && draw(series(last))).observe(cv.parentElement);

  Promise.all([fetch("data/candles.json", { cache: "no-store" }).then((r) => r.json()), fetch("/api/chain/vault").then((r) => (r.ok ? r.json() : null)).catch(() => null)]).then(([d, v]) => {
    D = d; window.__vault = v; list(); preset("clerks");
  }).catch(() => { $("bdLaws").textContent = "The price data could not be loaded. Try again in a minute."; });
})();
