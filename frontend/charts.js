/* Charts section: daily candles from data/candles.json (Massive, delayed), drawn on a canvas, with the Measurer's
   latest whole-basket read from data/mainnet-cycles.json. Indicators are computed by the data job, not here. */
(() => {
  const $ = (id) => document.getElementById(id);
  const cv = $("chCanvas"); if (!cv) return;
  const ctx = cv.getContext("2d"), tip = $("chTip");
  const UP = "#18a862", DN = "#e0533f", GRID = "#efefec", INK = "#111", MUTE = "#8a8a86";
  const ORDER = ["SPY", "QQQ", "NVDA", "MSFT", "AAPL", "AMZN", "GOOGL", "META", "TSLA", "AMD", "MU", "SGOV"];
  let D = null, sym = "NVDA", range = 66, hover = -1;

  const fmt = (n, d = 2) => Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const sign = (n) => (n > 0 ? "+" : "") + fmt(n, 1) + "%";
  const sma = (c, n, i) => (i + 1 >= n ? c.slice(i + 1 - n, i + 1).reduce((a, b) => a + b, 0) / n : null);

  function chips() {
    $("chChips").innerHTML = ORDER.filter((s) => D.tickers[s]).map((s) => `<button type="button" role="tab" data-s="${s}" aria-selected="${s === sym}">${s}</button>`).join("");
  }
  function pick(s) {
    if (!D.tickers[s]) return; sym = s; hover = -1;
    document.querySelectorAll("#chChips button").forEach((b) => b.setAttribute("aria-selected", b.dataset.s === s));
    const t = D.tickers[s], st = t.stats;
    $("chSym").textContent = s; $("chName").textContent = t.name;
    $("chLast").textContent = "$" + fmt(st.last);
    const c = $("chChg"); c.textContent = st.chg1d == null ? "" : `${sign(st.chg1d)} today`; c.className = st.chg1d >= 0 ? "up" : "dn";
    $("chS20").textContent = st.chg20d == null ? "—" : sign(st.chg20d);
    $("chRsi").textContent = fmt(st.rsi14, 1);
    $("chVol").textContent = fmt(st.vol30, 1) + "%";
    $("chTrend").textContent = { up: "Up (above both averages)", down: "Down (below both averages)", mixed: "Mixed" }[st.trend];
    $("chLine").textContent = line(s, st);
    draw();
  }
  // one plain sentence from the numbers, so a visitor gets the gist without reading the table
  function line(s, st) {
    if (s === "SGOV") return "The T-bill sleeve: it barely moves, and that is the point. It is where the clerks park value when they lean risk-off.";
    const heat = st.rsi14 >= 70 ? "stretched after a run" : st.rsi14 <= 30 ? "washed out after a fall" : st.rsi14 >= 55 ? "firm" : st.rsi14 <= 45 ? "soft" : "neutral";
    const tr = st.trend === "up" ? "in an uptrend" : st.trend === "down" ? "in a downtrend" : "without a clear trend";
    const v = st.vol30 >= 50 ? "very jumpy" : st.vol30 >= 30 ? "jumpy" : "calm";
    return `${s} is ${tr}, ${heat} (RSI ${fmt(st.rsi14, 0)}), and ${v} at ${fmt(st.vol30, 0)}% yearly volatility.`;
  }

  function size() {
    const r = cv.parentElement.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return r;
  }
  let geo = null;
  function draw() {
    if (!D) return;
    const { width: W, height: H } = size(), all = D.tickers[sym].bars, bars = all.slice(-range), off = all.length - bars.length;
    const closes = all.map((b) => b[4]);
    const padR = 58, padT = 10, volH = Math.round(H * 0.16), plotH = H - volH - padT - 22, plotW = W - padR;
    let lo = Infinity, hi = -Infinity, vmax = 0;
    bars.forEach((b) => { lo = Math.min(lo, b[3]); hi = Math.max(hi, b[2]); vmax = Math.max(vmax, b[5]); });
    const span = hi - lo || 1; lo -= span * 0.06; hi += span * 0.06;
    const y = (p) => padT + (1 - (p - lo) / (hi - lo)) * plotH, step = plotW / bars.length, bw = Math.max(1, Math.min(14, step * 0.62));
    geo = { step, bars, padR, plotW };
    ctx.clearRect(0, 0, W, H);
    // grid and price axis
    ctx.font = "11px 'Space Mono', monospace"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    for (let i = 0; i <= 4; i++) {
      const p = lo + ((hi - lo) * i) / 4, yy = Math.round(y(p)) + 0.5;
      ctx.strokeStyle = GRID; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
      ctx.fillStyle = MUTE; ctx.fillText(fmt(p, p < 10 ? 2 : p < 1000 ? 1 : 0), plotW + 8, yy);
    }
    // month labels
    ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
    let lastM = "";
    bars.forEach((b, i) => { const m = b[0].slice(0, 7); if (m !== lastM && i > 1) { ctx.fillStyle = MUTE; ctx.fillText(new Date(b[0] + "T00:00:00Z").toLocaleString("en-US", { month: "short", timeZone: "UTC" }), i * step + step / 2, H - 4); } lastM = m; });
    // volume
    bars.forEach((b, i) => { const h = (b[5] / (vmax || 1)) * (volH - 6), x = i * step + (step - bw) / 2; ctx.fillStyle = b[4] >= b[1] ? "rgba(24,168,98,.22)" : "rgba(224,83,63,.22)"; ctx.fillRect(x, H - 22 - h, bw, h); });
    // averages
    for (const [n, col] of [[20, "#3b6cf6"], [50, "#e7b04b"]]) {
      ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.beginPath(); let on = false;
      bars.forEach((_, i) => { const v = sma(closes, n, off + i); if (v == null) return; const xx = i * step + step / 2; on ? ctx.lineTo(xx, y(v)) : ctx.moveTo(xx, y(v)); on = true; });
      ctx.stroke();
    }
    // candles
    bars.forEach((b, i) => {
      const [, o, h, l, c] = b, x = i * step + step / 2, col = c >= o ? UP : DN;
      ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, y(h)); ctx.lineTo(Math.round(x) + 0.5, y(l)); ctx.stroke();
      const top = y(Math.max(o, c)), bh = Math.max(1, Math.abs(y(o) - y(c)));
      ctx.fillStyle = col; ctx.fillRect(Math.round(x - bw / 2), Math.round(top), Math.round(bw), Math.round(bh));
    });
    // last price tag
    const lc = bars.at(-1)[4], ly = y(lc);
    ctx.fillStyle = INK; ctx.fillRect(plotW + 2, ly - 9, padR - 4, 18); ctx.fillStyle = "#fff"; ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillText(fmt(lc, lc < 1000 ? 2 : 0), plotW + 7, ly);
    // crosshair
    if (hover >= 0 && hover < bars.length) {
      const x = Math.round(hover * step + step / 2) + 0.5;
      ctx.strokeStyle = "rgba(17,17,17,.35)"; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, H - 22); ctx.stroke(); ctx.setLineDash([]);
      const [d, o, h, l, c, v] = bars[hover];
      tip.innerHTML = `<b>${d}</b><span>O ${fmt(o)}</span><span>H ${fmt(h)}</span><span>L ${fmt(l)}</span><span>C ${fmt(c)}</span><span>Vol ${(v / 1e6).toFixed(1)}M</span>`;
      tip.hidden = false; tip.style.left = (x > plotW / 2 ? Math.max(4, x - tip.offsetWidth - 10) : x + 10) + "px";
    } else tip.hidden = true;
  }
  const move = (e) => { if (!geo) return; const r = cv.getBoundingClientRect(), i = Math.floor((e.clientX - r.left) / geo.step); const n = i >= 0 && i < geo.bars.length && e.clientX - r.left < geo.plotW ? i : -1; if (n !== hover) { hover = n; draw(); } };
  cv.addEventListener("pointermove", move); cv.addEventListener("pointerdown", move);
  cv.addEventListener("pointerleave", () => { hover = -1; draw(); });

  $("chChips").addEventListener("click", (e) => { const b = e.target.closest("button[data-s]"); if (b) pick(b.dataset.s); });
  document.querySelectorAll(".ch-range button").forEach((b) => b.addEventListener("click", () => {
    range = Number(b.dataset.r); document.querySelectorAll(".ch-range button").forEach((x) => x.classList.toggle("on", x === b)); hover = -1; draw();
  }));
  // search by ticker or company name; names outside the basket get a plain answer instead of an empty chart
  const q = $("chQ"), miss = $("chMiss");
  // best match first: exact ticker, ticker prefix, a word of the name that starts with it, then anywhere in the name
  const find = (v) => { const s = v.trim().toUpperCase(); if (!s) return null; const ks = ORDER.filter((k) => D.tickers[k]), nm = (k) => D.tickers[k].name.toUpperCase();
    return ks.find((k) => k === s) || ks.find((k) => k.startsWith(s)) || ks.find((k) => nm(k).split(/[\s-]+/).some((w) => w.startsWith(s))) || (s.length > 2 ? ks.find((k) => nm(k).includes(s)) : null) || null; };
  q.addEventListener("input", () => { if (!D) return; const f = find(q.value); miss.hidden = true; if (f && f !== sym) pick(f); });
  q.addEventListener("keydown", (e) => { if (e.key !== "Enter" || !D) return; const f = find(q.value); if (f) { pick(f); miss.hidden = true; } else if (q.value.trim()) { miss.hidden = false; miss.textContent = `${q.value.trim().toUpperCase()} is not in the basket. The vault can hold: ${ORDER.filter((k) => D.tickers[k]).join(", ")}.`; } });
  if ("ResizeObserver" in window) new ResizeObserver(() => draw()).observe(cv.parentElement); else addEventListener("resize", draw);

  fetch("data/candles.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d) => {
    if (!d || !d.tickers || !Object.keys(d.tickers).length) { $("chOverall").textContent = "Charts are being refreshed. Try again in a few minutes."; return; }
    D = d; if (!D.tickers[sym]) sym = ORDER.find((k) => D.tickers[k]);
    $("chSrc").textContent = `· ${d.source}, updated ${d.generatedAt.slice(0, 16).replace("T", " ")} UTC`;
    chips(); pick(sym);
  }).catch(() => {});
  fetch("data/mainnet-cycles.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((log) => {
    const c = log && log.cycles && log.cycles[0]; if (!c) return;
    const m = (c.transcript || []).find((x) => x.clerk === "Measurer");
    // the log appends a source line and repeats the correlation figure; keep the clerk's own words
    if (m) $("chOverall").textContent = m.text.replace(/\s*Prices:.*$/, "").replace(/\s*Average 60-day correlation [\d.]+\.?\s*$/, "");
    $("chWhen").textContent = `From the ${c.label || "latest"} cycle on the mainnet vault.`;
  }).catch(() => {});
})();
