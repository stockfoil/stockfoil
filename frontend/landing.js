// Stockfoil Index landing. Every visual here is drawn in code: ASCII cloud sky, the hero curve,
// the clerk carousel, feature illustrations, the pinned cycle diagram, the ASCII tally stick.
// The clerks' public log is read first (at most 2.5 s) so the hero can show the vault's real mainnet cycles.
const __landing = () => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const NS = "http://www.w3.org/2000/svg";
  const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const S = (tag, a = {}, p) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); if (p) p.append(e); return e; };
  const T = (p, x, y, txt, a = {}) => { const t = S("text", { x, y, ...a }, p); t.textContent = txt; return t; };
  const label = (p, x, y, txt, cls = "") => { const g = S("g", { class: cls }, p); const w = txt.length * 7.2 + 14; S("rect", { x, y: y - 14, width: w, height: 20, rx: 3, class: "lbl" }, g); T(g, x + 7, y, txt); return g; };

  // ------------------------------------------------------------------ value noise + fbm
  const P = new Uint8Array(512); { const p = [...Array(256).keys()]; let s = 7; for (let i = 255; i > 0; i--) { s = (s * 16807) % 2147483647; const j = s % (i + 1); [p[i], p[j]] = [p[j], p[i]]; } for (let i = 0; i < 512; i++) P[i] = p[i & 255]; }
  const fade = (t) => t * t * (3 - 2 * t);
  function vnoise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const h = (a, b) => P[(P[(a & 255)] + (b & 255)) & 511] / 255;
    const u = fade(xf), v = fade(yf);
    const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  const fbm = (x, y) => { let s = 0, a = .5, f = 1; for (let i = 0; i < 5; i++) { s += a * vnoise(x * f, y * f); f *= 2.03; a *= .5; } return s; };
  const mix = (a, b, t) => a + (b - a) * t;
  const rgb = (c1, c2, t) => `rgb(${mix(c1[0], c2[0], t) | 0},${mix(c1[1], c2[1], t) | 0},${mix(c1[2], c2[2], t) | 0})`;
  const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

  // runs fn(t) on a canvas only while it's on screen
  function animate(canvas, draw, fps = 10) {
    let vis = false, last = 0, t0 = performance.now();
    new IntersectionObserver(([e]) => { vis = e.isIntersecting; }).observe(canvas);
    const loop = (now) => { if (vis && now - last > 1000 / fps) { last = now; draw((now - t0) / 1000); } requestAnimationFrame(loop); };
    draw(0);
    if (!REDUCED) requestAnimationFrame(loop);
  }
  function fit(canvas) {
    const r = canvas.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 1.5);
    canvas.width = Math.max(1, r.width * d | 0); canvas.height = Math.max(1, r.height * d | 0);
    const ctx = canvas.getContext("2d"); ctx.setTransform(d, 0, 0, d, 0, 0);
    return { ctx, w: r.width, h: r.height };
  }

  // ------------------------------------------------------------------ hero sky
  // A painted cloud bank (assets/clouds*.webp, baked by tools/bake_clouds.py) with parallax, under a live ASCII layer:
  // one sharp copy blended with overlay, one blurred copy with plus-lighter, a slow light sweep, a cursor glow,
  // and a few glyphs changing every beat.
  (function sky() {
    const img = document.querySelector("[data-parallax]");
    if (img && !REDUCED) {
      let ticking = false;
      addEventListener("scroll", () => {
        if (ticking) return; ticking = true;
        requestAnimationFrame(() => { const y = Math.min(scrollY, 1400); img.style.transform = `translate3d(0, ${y * 0.18}px, 0)`; ticking = false; });
      }, { passive: true });
    }

    const field = document.querySelector("[data-ascii-field]");
    if (!field) return;
    const [sharp, glow] = field.querySelectorAll("canvas");
    const COLS = 293, LINE = 8.906 / 4.9147, FONT = 8.438 / 4.9147, BLUR = 10, SWEEP = 46200;
    fetch("assets/ascii-grid.txt").then((r) => r.ok ? r.text() : "").then((txt) => {
      const rows = txt.replace(/\r/g, "").split("\n").filter(Boolean).map((l) => l.split(""));
      if (!rows.length) return;
      // glyphs sorted by ink, so "churn" nudges a cell one step lighter or darker
      const used = [...new Set(rows.flat())].filter((c) => c !== " ");
      const ink = (c) => { const t = document.createElement("canvas"); t.width = t.height = 24; const x = t.getContext("2d"); x.font = "18px 'Space Mono', monospace"; x.fillStyle = "#fff"; x.fillText(c, 2, 19); let n = 0; const d = x.getImageData(0, 0, 24, 24).data; for (let i = 3; i < d.length; i += 4) n += d[i]; return n; };
      const ramp = [" ", ...used.sort((p, q) => ink(p) - ink(q))];
      const at = new Map(ramp.map((c, i) => [c, i]));
      const base = document.createElement("canvas"), bx = base.getContext("2d");
      const sx = sharp.getContext("2d"), gx = glow.getContext("2d");
      const st = { w: 1, h: 1, cw: 1, ch: 1, dpr: 1, gridH: 1 };
      const cell = (i, j, c) => { bx.clearRect(i * st.cw, j * st.ch, st.cw, st.ch); if (c !== " ") bx.fillText(c, i * st.cw, j * st.ch + st.ch * 0.78); };
      function layout() {
        const r = sharp.getBoundingClientRect(); if (!r.width) return;
        st.dpr = Math.min(devicePixelRatio || 1, 2, 1700 / r.width); st.w = r.width; st.h = r.height;
        st.cw = st.w / COLS; st.ch = st.cw * LINE; st.gridH = st.ch * rows.length;
        for (const c of [sharp, base]) { c.width = Math.round(st.w * st.dpr); c.height = Math.round(st.h * st.dpr); }
        glow.width = Math.round(st.w * st.dpr * 0.5); glow.height = Math.round(st.h * st.dpr * 0.5);
        sx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0); bx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0); gx.setTransform(st.dpr * 0.5, 0, 0, st.dpr * 0.5, 0, 0);
        bx.clearRect(0, 0, st.w, st.h); bx.fillStyle = "#fff"; bx.font = `${st.cw * FONT}px 'Space Mono', monospace`;
        rows.forEach((row, j) => row.forEach((c, i) => cell(i, j, c)));
      }
      const mouse = { x: 0, y: 0, on: false };
      const hero = field.closest("section");
      hero.addEventListener("pointermove", (e) => { if (e.pointerType !== "mouse") return; const r = sharp.getBoundingClientRect(); mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top; mouse.on = true; });
      hero.addEventListener("pointerleave", () => (mouse.on = false));
      function churn() {
        for (let k = 0; k < 260; k++) {
          const j = Math.random() * rows.length | 0, i = Math.random() * rows[j].length | 0, c = rows[j][i], n = at.get(c) ?? 0;
          if (n < 1) continue;
          const m = n + (Math.random() < 0.5 ? -1 : 1), next = ramp[m < 1 || m >= ramp.length ? n : m];
          cell(i, j, next);
        }
      }
      function paint(now) {
        sx.clearRect(0, 0, st.w, st.h);
        sx.save(); sx.translate(0, st.gridH); sx.scale(1, -1); sx.drawImage(base, 0, 0, st.w, st.h); sx.restore();
        // light sweep across the grid every ~46 s
        const p = (now % SWEEP) / SWEEP * 1.84 - 0.42, cl = (v) => Math.max(0, Math.min(1, v));
        const g = sx.createLinearGradient(0, 0, st.w, 0);
        g.addColorStop(0, "rgba(255,255,255,0)");
        if (cl(p - 0.21) > 0) g.addColorStop(cl(p - 0.21), "rgba(255,255,255,0)");
        g.addColorStop(cl(p), `rgba(255,255,255,${Math.max(0, 0.55 * (1 - Math.abs(cl(p) - p) / 0.42))})`);
        if (cl(p + 0.21) > cl(p) && cl(p + 0.21) < 1) g.addColorStop(cl(p + 0.21), "rgba(255,255,255,0)");
        g.addColorStop(1, "rgba(255,255,255,0)");
        sx.save(); sx.globalCompositeOperation = "source-atop"; sx.fillStyle = g; sx.fillRect(0, 0, st.w, st.h);
        if (mouse.on) { const rg = sx.createRadialGradient(mouse.x, mouse.y, 0, mouse.x, mouse.y, 190); rg.addColorStop(0, "rgba(255,255,255,.9)"); rg.addColorStop(1, "rgba(255,255,255,0)"); sx.fillStyle = rg; sx.fillRect(0, 0, st.w, st.h); }
        sx.restore();
      }
      function blurPass() { gx.clearRect(0, 0, st.w, st.h); gx.filter = `blur(${BLUR * 0.5}px)`; gx.drawImage(sharp, 0, 0, st.w, st.h); gx.filter = "none"; }
      let visible = true, raf = 0, last = 0, lastChurn = 0, frame = 0;
      const loop = (now) => {
        raf = requestAnimationFrame(loop);
        if (now - last < 33.3) return; last = now; frame++;
        if (now - lastChurn > 300) { lastChurn = now; churn(); }
        paint(now); if (frame % 2 === 0) blurPass();
      };
      const start = () => { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(loop); };
      const stop = () => { cancelAnimationFrame(raf); raf = 0; };
      document.fonts.ready.then(() => {
        layout(); paint(0); blurPass();
        if (REDUCED) return;
        new IntersectionObserver(([e]) => { visible = e.isIntersecting; visible ? start() : stop(); }, { rootMargin: "200px" }).observe(sharp);
        document.addEventListener("visibilitychange", () => (document.hidden ? stop() : start()));
        start();
      });
      let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { layout(); paint(performance.now()); blurPass(); }, 150); });
    }).catch(() => {});
  })();

  // ------------------------------------------------------------------ hero curve + cycle marks (the real mainnet cycles)
  (function curve() {
    const svg = $("#heroCurve"), marks = $("#heroMarks");
    const pts = [[0, 120], [180, 150], [345, 182], [560, 160], [690, 120], [860, 96], [1006, 70], [1200, 40], [1440, 18]];
    const d = pts.reduce((s, [x, y], i) => i ? s + ` S${x - 60},${y} ${x},${y}` : `M${x},${y}`, "");
    const line = S("path", { d, class: "line" }, svg);
    S("path", { d: "M0,150 C300,200 520,230 760,190 S1180,150 1440,130", class: "ghost" }, svg);
    const L = line.getTotalLength(); line.style.strokeDasharray = L; line.style.strokeDashoffset = REDUCED ? 0 : L;
    line.getBoundingClientRect(); line.style.transition = "stroke-dashoffset 2.6s cubic-bezier(.3,.6,.2,1)"; requestAnimationFrame(() => (line.style.strokeDashoffset = 0));
    // the marks are the vault's real cycles on mainnet (oldest left); the scripted ones only show if the log can't load
    const M = [
      { x: 345, y: 182, top: "cycle 1 · hot CPI", b: "TRIMMED · 5.0% SOLD" },
      { x: 690, y: 120, top: "cycle 2 · chip earnings", b: "HELD · BUDGET SPENT", hold: true },
      { x: 1006, y: 70, top: "cycle 3 · next day", b: "APPROVED · 3.0% SOLD" },
    ];
    const real = window.__mainnetLog && (window.__mainnetLog.cycles || []).slice(0, 3).reverse();
    if (real && real.length === 3) real.forEach((c, i) => {
      const day = new Date(c.recordedAt || Date.now()).toLocaleString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
      const held = c.verdict === "hold", empty = !(c.navBeforeUsd > 0);
      M[i].top = `mainnet · ${day}`; M[i].hold = held;
      M[i].b = held ? (empty ? "HELD · VAULT EMPTY" : "HELD") : `APPROVED · DECISION #${c.registryId ?? "?"}`;
    });
    const knobs = M.map((m) => { const c = S("circle", { cx: m.x, cy: m.y, r: 4.5, class: "knob", opacity: 0 }, svg); S("circle", { cx: m.x, cy: m.y, r: 9, fill: "none", stroke: "rgba(255,255,255,.4)", opacity: 0 }, svg); return c; });
    const els = M.map((m) => { const e = document.createElement("div"); e.className = "mark"; e.innerHTML = `${m.top}<b class="${m.hold ? "hold" : ""}">${m.b}</b>`; marks.append(e); return e; });
    function place() {
      const r = svg.getBoundingClientRect(), hr = svg.parentElement.getBoundingClientRect();
      M.forEach((m, i) => {
        const x = r.left - hr.left + (m.x / 1440) * r.width, y = r.top - hr.top + m.y;
        els[i].style.left = x + "px"; els[i].style.top = (y - 104) + "px"; els[i].style.setProperty("--drop", "52px");
      });
    }
    place(); addEventListener("resize", place);
    M.forEach((_, i) => setTimeout(() => { els[i].classList.add("in"); knobs[i].setAttribute("opacity", 1); knobs[i].nextSibling.setAttribute("opacity", 1); }, REDUCED ? 0 : 900 + i * 650));
  })();

  // ------------------------------------------------------------------ clerk sigils (shared)
  const SIG = {
    almanac: "M-14 6a15 15 0 1 0 14-20a11 11 0 0 1-14 20zM12-18l3-5M19-9l6-1M15 1l5 3",
    measurer: "M0-18v6M0-12l-12 30M0-12l12 30M-8 8h16M-14 22h6M8 22h6",
    steward: "M-14 18L12-14q5-5 2-8t-8 2L-16 16zM-16 18h14M4-12l6 6",
    warden: "M0-20l16 6v9c0 11-8 17-16 20c-8-3-16-9-16-20v-9zM-7 1l5 5 9-10",
  };
  const CLERKS = [
    { id: "almanac", tab: "macro", name: "Almanac", alias: "Macro", does: "Reads CPI, rates, the Fed calendar, filings and a fixed list of news feeds. Scores risk from 0 (on) to 1 (off).", cannot: "Has no key. Can't trade." },
    { id: "measurer", tab: "quant", name: "Measurer", alias: "Quant", does: "Reads every Chainlink feed, the sequencer feed and pool depth. Flags volatility, momentum and price impact.", cannot: "Won't use a price older than its limit." },
    { id: "steward", tab: "pm", name: "Steward", alias: "Portfolio Manager", does: "Turns both reports into target weights and writes the case for them. Holds the only key that can trade.", cannot: "Can't send funds anywhere or pick its own price floor." },
    { id: "warden", tab: "risk", name: "Warden", alias: "Risk", does: "Runs the contract's checks before anything is signed. Approves, trims to fit, or holds.", cannot: "Can shrink a trade, never grow one. Can't loosen a law." },
  ];
  const sigil = (id, size = 60) => `<svg viewBox="${-size / 2} ${-size / 2} ${size} ${size}" aria-hidden="true"><path d="${SIG[id]}"/></svg>`;

  // ------------------------------------------------------------------ carousel: what the clerks said (the real mainnet cycle)
  (function quotes() {
    const Q = [
      { id: "almanac", q: "Core CPI beat by 0.3 points and futures stopped pricing a cut. High-multiple tech carries the most downside here.", big: "0.71", small: "risk score, risk-off" },
      { id: "measurer", q: "Volatility agrees. NVDA's 20-day vol jumped from 38% to 52%, and the basket is moving as one block.", big: "52%", small: "NVDA 20-day vol" },
      { id: "steward", q: "Sell 6.0% of NAV across NVDA, TSLA, META and AVGO. Put 4.5% into T-bills and 1.5% into cash.", big: "6.0%", small: "proposed to sell" },
      { id: "warden", q: "Only 5.0% of today's turnover budget is left. Every leg scaled to 83%. Approved with changes.", big: "5.0%", small: "after the trim" },
    ];
    // the clerks' own words from the vault's latest applied cycle on mainnet; the scripted cycle is only a fallback
    let tag = "SIMULATED · HOT CPI";
    const log = window.__mainnetLog, live = log && (log.cycles || []).find((c) => c.applied && c.transcript && c.transcript.length >= 4);
    if (live) {
      const said = (who) => (live.transcript.find((t) => t.clerk === who) || {}).text || "";
      const cut = (t, n = 175) => { t = t.replace(/\s*(Risk score|Read:|Average 60-day|Prices:|Sells:).*$/s, ""); if (t.length <= n) return t; const d = t.lastIndexOf(". ", n); return d > 80 ? t.slice(0, d + 1) : t.slice(0, t.lastIndexOf(" ", n)) + "…"; };
      const risk = (said("Almanac").match(/Risk score ([\d.]+)/) || [])[1];
      const bought = Object.values((live.trades || {}).buys || {}).reduce((a, b) => a + b, 0);
      const checks = Object.values(live.checks || {}), pass = checks.filter((c) => c.status === "pass").length;
      Q.splice(0, Q.length,
        { id: "almanac", q: cut(said("Almanac")), big: risk || "—", small: "risk score" },
        { id: "measurer", q: cut(said("Measurer")), big: (said("Measurer").match(/-?\d+(\.\d+)?%/) || ["—"])[0], small: "from the Measurer's read" },
        { id: "steward", q: cut(said("Steward")), big: bought + "%", small: "of NAV put to work" },
        { id: "warden", q: cut(said("Warden") || "All five checks pass. Approved as proposed."), big: `${pass}/${checks.length || 5}`, small: "checks passed" });
      tag = `MAINNET · DECISION #${live.registryId ?? "?"}`;
      $(".quotes").setAttribute("aria-label", "What the clerks said in the vault's latest cycle on mainnet");
    }
    const track = $("#qTrack");
    const cards = Q.map((x) => {
      const c = CLERKS.find((k) => k.id === x.id);
      const el = document.createElement("figure"); el.className = "qcard"; el.setAttribute("aria-roledescription", "slide");
      el.innerHTML = `<div><blockquote>${x.q}”</blockquote><figcaption class="qwho"><span class="av">${sigil(x.id)}</span><span>The ${c.name}<small>${c.alias} agent · Stockfoil Index</small></span></figcaption></div>
        <div class="qside"><span class="v">${tag}</span><b>${x.big}</b><span>${x.small}</span></div>`;
      track.append(el); return el;
    });
    let i = 0, paused = REDUCED, timer;
    const show = (n) => { i = (n + Q.length) % Q.length; cards.forEach((c, k) => { c.classList.toggle("on", k === i); c.classList.toggle("prev", k === (i - 1 + Q.length) % Q.length); c.classList.toggle("next", k === (i + 1) % Q.length); c.setAttribute("aria-hidden", k !== i); }); };
    const arm = () => { clearInterval(timer); if (!paused) timer = setInterval(() => show(i + 1), 6000); };
    $("#qPrev").onclick = () => { show(i - 1); arm(); };
    $("#qNext").onclick = () => { show(i + 1); arm(); };
    const pb = $("#qPause");
    const setP = () => { pb.innerHTML = paused ? '<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M9 6v12M15 6v12"/></svg>'; pb.setAttribute("aria-label", paused ? "Play" : "Pause"); };
    pb.onclick = () => { paused = !paused; setP(); arm(); };
    show(0); setP(); arm();
  })();

  // ------------------------------------------------------------------ basket band
  (function band() {
    // the real mainnet basket; weights from the clerks' published log once the vault holds something
    const H = [["SPY", "500 largest US cos ≤ 25%"], ["QQQ", "Nasdaq-100 ≤ 25%"], ["NVDA", "≤ 15%"], ["MSFT", "≤ 15%"], ["AAPL", "≤ 15%"], ["AMZN", "≤ 15%"], ["GOOGL", "≤ 15%"], ["META", "≤ 15%"], ["TSLA", "≤ 15%"], ["AMD", "≤ 15%"], ["MU", "≤ 15%"], ["SGOV", "T-bills ≤ 25%"], ["USDG", "cash ≥ 2%"]];
    const draw = (rows) => { const html = rows.map(([s, w]) => `<span>${s}<small>${w}</small></span>`).join(""); $("#band").innerHTML = html + html; };
    draw(H);
    fetch("data/mainnet-cycles.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((log) => {
      const v = log && log.vault; if (!v || !v.weights) return;
      const note = $("#basketNote");
      if (!(v.navUsd > 0)) { if (note) note.textContent = "The vault is open and still empty, so there are no weights yet. They appear here after the first deposit and the next daily cycle."; return; }
      const wOf = (s) => (v.weights.find((x) => x.sym === (s === "SGOV" ? "BILL" : s)) || {}).weightPct;
      document.querySelectorAll("#basket tr[data-sym]").forEach((tr) => { const w = wOf(tr.dataset.sym); if (w != null) tr.querySelector(".w").textContent = w.toFixed(1) + "%"; });
      draw(H.map(([s]) => [s, (wOf(s) ?? 0).toFixed(1) + "%"]));
      if (note) note.textContent = `Weights from the mainnet vault (NAV $${Math.round(v.navUsd).toLocaleString("en-US")}), updated ${new Date(log.generatedAt).toISOString().slice(0, 16).replace("T", " ")} UTC.`;
    }).catch(() => {});
  })();

  // ------------------------------------------------------------------ on chain: the real vault and its latest applied rebalance
  (function onchain() {
    const sec = $("#onchain"); if (!sec) return;
    const esc = (x) => String(x ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const usd = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: Math.abs(n) < 1000 ? 4 : 2 });
    const NAMES = { BILL: "SGOV (T-bills)", USDG: "USDG (cash)" };
    fetch("data/mainnet-cycles.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((log) => {
      if (!log || !log.vault || !Array.isArray(log.cycles)) return;
      const applied = log.cycles.filter((c) => c.applied && c.txUrl);
      if (!applied.length) return;
      const v = log.vault, c = applied[0];
      $("#ocNav").textContent = usd(v.navUsd);
      $("#ocNps").textContent = v.navPerShare != null ? Number(v.navPerShare).toFixed(4) : "—";
      $("#ocCount").textContent = String(applied.length);
      const last = log.cycles[0];
      $("#ocWhen").textContent = `${(last.recordedAt || log.generatedAt).slice(0, 16).replace("T", " ")} UTC · ${last.verdict}`;
      $("#ocTx").href = c.txUrl;
      $("#ocTitle").textContent = `Decision #${c.registryId ?? "?"} · ${(c.recordedAt || "").slice(0, 10)}`;
      $("#ocVerdict").textContent = c.verdict === "approve" ? "approved and sent" : c.verdict;
      const ws = (v.weights || []).filter((w) => w.weightPct > 0).sort((a, b) => b.weightPct - a.weightPct);
      $("#ocWeights").innerHTML = ws.map((w) => `<li><span>${esc(NAMES[w.sym] || w.sym)}</span><i style="--w:${Math.min(100, w.weightPct)}%"></i><b>${w.weightPct.toFixed(1)}%</b></li>`).join("");
      const t = c.trades || {}, side = (o) => Object.entries(o || {}).map(([k, p]) => `${esc(NAMES[k] || k)} ${p}%`).join(", ") || "none";
      $("#ocTrade").innerHTML = `Bought ${side(t.buys)} of NAV, paid from ${side(t.sells)}. NAV ${usd(c.navBeforeUsd)} before, ${usd(c.navAfterUsd)} after, read by the contract in the same transaction.`;
      const st = (c.transcript || []).find((x) => x.clerk === "Steward"); // the proposal, not the later acceptance
      $("#ocQuote").textContent = st ? st.text.replace(/\s*Sells:.*$/, "") : "";
      $("#ocChecks").innerHTML = Object.entries(c.checks || {}).map(([k, x]) => `<li class="${esc(x.status)}"><b>${esc(k)}</b> ${esc(x.detail)}</li>`).join("");
      $("#ocHash").textContent = c.rationaleHash;
      sec.hidden = false;
    }).catch(() => {});
  })();

  // ------------------------------------------------------------------ the Almanac, live (data/almanac.json, published daily)
  (function almanacPanel() {
    const box = $("#almanac"); if (!box) return;
    const txt = (sel, t) => { const n = $(sel); if (n) n.textContent = t; };
    fetch("data/almanac.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((a) => {
      if (!a) { txt("#almWord", "No reading yet"); return; }
      const word = { bullish: "Bullish", bearish: "Bearish", neutral: "Neutral" }[a.lean] || a.lean;
      const w = $("#almWord"); w.textContent = word; w.dataset.lean = a.lean;
      $("#almDot").style.left = `${Math.max(0, Math.min(1, a.riskScore)) * 100}%`;
      txt("#almScore", `Risk score ${a.riskScore.toFixed(2)} of 1 · ${a.label}`);
      txt("#almRead", a.read);
      txt("#almBias", `In its words: ${a.bias.replace(/^lean\s+/i, "")}`);
      // which of the vault's names the lean points away from or toward
      const MAP = { semiconductors: ["NVDA", "AMD", "MU"], software: ["MSFT"], hardware: ["AAPL"], consumer: ["AMZN", "TSLA"], communication: ["GOOGL", "META"], "broad market": ["SPY", "QQQ"], "T-bills": ["SGOV"] };
      const tilt = $("#almTilt");
      for (const [key, label, cls] of [["awayFrom", "Leans away from", "away"], ["toward", "Leans toward", "toward"]]) {
        const secs = (a[key] || []).filter((x) => MAP[x]); if (!secs.length) continue;
        const row = document.createElement("div"); row.className = `row ${cls}`;
        const h = document.createElement("span"); h.className = "h"; h.textContent = label; row.append(h);
        for (const sct of secs) for (const t of MAP[sct]) { const c = document.createElement("span"); c.className = "tk"; c.textContent = t; c.title = sct; row.append(c); }
        tilt.append(row);
      }
      txt("#almWhen", `Updated ${new Date(a.generatedAt).toISOString().slice(0, 16).replace("T", " ")} UTC.`);
      const fred = $("#almFred");
      for (const s of (a.macro && a.macro.series) || []) {
        const tr = document.createElement("tr");
        const v = s.yoyPct != null ? `${s.yoyPct.toFixed(1)}% y/y` : `${s.value}${/%/.test(s.label) ? "%" : ""}`;
        [s.label.replace(/ \(.*\)$/, ""), v, s.date].forEach((t, i) => { const td = document.createElement("td"); td.textContent = t; if (i) td.className = "n"; tr.append(td); });
        fred.append(tr);
      }
      const list = $("#almNews");
      for (const n of a.news || []) {
        const li = document.createElement("li");
        const el = n.url && /^https:\/\//.test(n.url) ? document.createElement("a") : document.createElement("div");
        if (el.tagName === "A") { el.href = n.url; el.target = "_blank"; el.rel = "noopener noreferrer"; }
        const meta = document.createElement("span"); meta.className = "meta"; meta.textContent = `${n.date} · ${n.source}${n.ticker ? " · " + n.ticker : ""}`;
        const t = document.createElement("b"); t.textContent = n.title;
        el.append(meta, t);
        if (n.detail) { const d = document.createElement("small"); d.textContent = n.detail; el.append(d); }
        li.append(el); list.append(li);
      }
      if (!(a.news || []).length) { const li = document.createElement("li"); li.textContent = "No new releases in the window."; list.append(li); }
      const facts = $("#almFacts");
      for (const f of a.keyFacts || []) { const li = document.createElement("li"); li.textContent = f; facts.append(li); }
    }).catch(() => txt("#almWord", "No reading yet"));
  })();

  // ------------------------------------------------------------------ intro: ASCII orb (the basket)
  (function orb() {
    const cv = $("#orb"); let g = fit(cv); addEventListener("resize", () => { g = fit(cv); });
    const RAMP = " .-:=+*#%@";
    animate(cv, (t) => {
      const { ctx, w, h } = g; ctx.clearRect(0, 0, w, h);
      ctx.font = "9px 'Space Mono', monospace"; ctx.textBaseline = "top";
      const R = Math.min(h * 1.05, w * .42), cx = w * .55, cy = h * 1.0, cw = 6, ch = 8;
      for (let y = 0; y < h; y += ch) for (let x = 0; x < w; x += cw) {
        const dx = (x - cx) / R, dy = (y - cy) / R, r2 = dx * dx + dy * dy;
        if (r2 > 1) continue;
        const z = Math.sqrt(1 - r2);
        const lon = Math.atan2(dx, z) + t * .25, lat = Math.asin(-dy);
        const band = (Math.sin(lon * 12) > .86 ? .35 : 0) + (Math.abs(Math.sin(lat * 10)) < .12 ? .25 : 0);
        const lightv = Math.max(0, dx * -.4 + -dy * .5 + z * .75);
        const v = Math.min(.99, lightv * .75 + band);
        ctx.fillStyle = `rgba(28,32,30,${.12 + v * .55})`;
        ctx.fillText(RAMP[(v * RAMP.length) | 0], x, y);
      }
    }, 12);
  })();

  // ------------------------------------------------------------------ feature illustrations
  (function illKey() {
    const s = $("#illKey");
    for (let x = 0; x <= 420; x += 30) S("line", { x1: x, y1: 0, x2: x, y2: 300, class: "gridl" }, s);
    const key = [210, 222];
    const seats = [["MACRO", 70, 70, false], ["QUANT", 160, 46, false], ["RISK", 260, 46, false], ["STEWARD", 350, 70, true]];
    for (const [n, x, y, can] of seats) {
      const p = S("path", { d: `M${x},${y + 10} C${x},${y + 90} ${key[0]},${key[1] - 90} ${key[0]},${key[1] - 22}`, class: can ? "ln glow" : "ln dash" }, s);
      S("circle", { cx: x, cy: y, r: 5, class: can ? "knob" : "", fill: can ? "#111" : "#b5b5b0" }, s);
      T(s, x - n.length * 3.4, y - 14, n);
      if (can) {
        const dot = S("circle", { r: 3.5, fill: "#3fdc8c" }, s);
        const L = p.getTotalLength(); let t = 0;
        if (!REDUCED) setInterval(() => { t = (t + .012) % 1; const q = p.getPointAtLength(t * L); dot.setAttribute("cx", q.x); dot.setAttribute("cy", q.y); }, 30);
        else { const q = p.getPointAtLength(L / 2); dot.setAttribute("cx", q.x); dot.setAttribute("cy", q.y); }
      }
    }
    S("rect", { x: key[0] - 58, y: key[1] - 22, width: 116, height: 40, rx: 6, fill: "#111", stroke: "#111", "stroke-width": 1.4 }, s);
    T(s, key[0] - 46, key[1] + 3, "rebalance()", { style: "font-size:13px;fill:#fff" });
    label(s, 30, 270, "READ ONLY ×3");
    label(s, 282, 270, "ONE KEY ✓");
  })();

  (function illOracle() {
    const s = $("#illOracle");
    const f = (x) => 150 + Math.sin(x / 55) * 26 + Math.sin(x / 23) * 6;
    const path = (off) => { let d = ""; for (let x = 20; x <= 400; x += 6) d += (x === 20 ? "M" : "L") + x + "," + (f(x) + off).toFixed(1); return d; };
    S("path", { d: path(-22), class: "ln dash" }, s); S("path", { d: path(22), class: "ln dash" }, s);
    S("path", { d: path(0), class: "ln glow" }, s);
    T(s, 24, 112, "+0.5%"); T(s, 24, 200, "−0.5%");
    label(s, 300, 44, "CHAINLINK");
    const fills = [[70, -8], [118, 12], [160, -4], [205, 15], [250, -14], [292, 46], [340, 6], [380, -10]];
    const g = S("g", {}, s);
    let k = 0;
    const step = () => {
      if (k >= fills.length) { g.innerHTML = ""; k = 0; }
      const [x, o] = fills[k++]; const bad = Math.abs(o) > 22;
      S("rect", { x: x - 4, y: f(x) + o - 4, width: 8, height: 8, class: bad ? "sq-r" : "sq-g" }, g);
      if (bad) label(g, x - 40, f(x) + o + 30, "REVERTED");
    };
    if (REDUCED) fills.forEach(step); else { step(); setInterval(step, 700); }
  })();

  (function illNotch() {
    const s = $("#illNotch");
    const x0 = 50, x1 = 370, y = 150, r = 30;
    S("ellipse", { cx: x0, cy: y, rx: 12, ry: r, class: "ln soft" }, s);
    S("path", { d: `M${x0},${y - r} L${x1},${y - r} M${x0},${y + r} L${x1},${y + r}`, class: "ln" }, s);
    S("ellipse", { cx: x1, cy: y, rx: 12, ry: r, class: "ln" }, s);
    S("path", { d: `M${x0 - 10},${y} L${x1 + 20},${y}`, class: "ln dash" }, s);
    T(s, x1 - 70, y + r + 26, "SPLIT LINE");
    const g = S("g", {}, s);
    const tag = label(s, 150, 64, "✓ RECORDED #1"); const tagText = tag.querySelector("text");
    let n = 0;
    const add = () => {
      if (n >= 9) { g.innerHTML = ""; n = 0; }
      const x = x0 + 30 + n * 34, w = 6 + (n % 3) * 3, dd = 14 + (n % 3) * 6;
      const p = S("path", { d: `M${x - w},${y - r} L${x},${y - r + dd} L${x + w},${y - r}`, class: "ln glow" }, g);
      if (!REDUCED) { p.style.strokeDasharray = 60; p.style.strokeDashoffset = 60; p.getBoundingClientRect(); p.style.transition = "stroke-dashoffset .5s"; p.style.strokeDashoffset = 0; }
      S("path", { d: `M${x - w},${y + r} L${x},${y + r - dd} L${x + w},${y + r}`, class: "ln soft" }, g);
      n++; tagText.textContent = `✓ RECORDED #${n}`;
    };
    if (REDUCED) for (let i = 0; i < 6; i++) add(); else { add(); setInterval(add, 1400); }
  })();

  (function illWeight() {
    const s = $("#illWeight");
    for (let x = 0; x <= 820; x += 68) S("line", { x1: x, y1: 0, x2: x, y2: 420, class: "gridl" }, s);
    for (let y = 30; y <= 420; y += 68) S("line", { x1: 0, y1: y, x2: 820, y2: y, class: "gridl" }, s);
    const cap = 120;
    S("line", { x1: 0, y1: cap, x2: 820, y2: cap, stroke: "#ef6b5a", "stroke-width": 1.2, "stroke-dasharray": "6 6" }, s);
    label(s, 690, cap - 10, "CAP 15%");
    S("path", { d: "M300,140 C330,110 350,66 380,64 C420,62 470,120 520,170", class: "ln dash" }, s);
    T(s, 340, 52, "PROPOSED 16.5%");
    const main = S("path", { d: "M40,250 C150,245 230,190 300,140 C330,124 350,122 380,122 C430,122 470,150 520,170 C580,192 640,196 700,160 C740,138 780,134 820,132", class: "ln glow", "stroke-width": 2.2 }, s);
    const L = main.getTotalLength(); main.style.strokeDasharray = L; main.style.strokeDashoffset = L;
    const pts = [[380, 122, "TRIMMED", "sq-a"], [520, 170, "HELD", "sq-r"], [700, 160, "APPROVED", "sq-g"]];
    const marks = pts.map(([x, y, t, c]) => { const g = S("g", { opacity: 0 }, s); S("line", { x1: x, y1: y, x2: x, y2: 420, class: "ln soft" }, g); S("rect", { x: x - 5, y: y - 5, width: 10, height: 10, class: c }, g); label(g, x + 10, y + 30, t); return g; });
    T(s, 40, 404, "NVDA WEIGHT · SIMULATED DAYS");
    const run = () => { main.style.transition = REDUCED ? "none" : "stroke-dashoffset 2.4s ease-out"; main.style.strokeDashoffset = 0; marks.forEach((m, i) => setTimeout(() => m.setAttribute("opacity", 1), REDUCED ? 0 : 900 + i * 500)); };
    new IntersectionObserver(([e], o) => { if (e.isIntersecting) { run(); o.disconnect(); } }, { threshold: .3 }).observe(s);
  })();

  // ------------------------------------------------------------------ clerk cards
  $("#clerkCards").innerHTML = CLERKS.map((c) => `
    <article class="card rv">
      <div class="art">${sigil(c.id, 64)}</div>
      <div class="body">
        <h3>${c.name}<small>${c.alias}</small></h3>
        <p>${c.does}</p>
        <p class="cannot">${c.cannot}</p>
        <a href="/app#${c.tab}">See its workflow <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M8 7h9v9"/></svg></a>
      </div>
    </article>`).join("");

  // ------------------------------------------------------------------ pinned cycle diagram
  (function pinned() {
    const s = $("#pinSvg");
    const rows = [["NVDA", 13.5, 16.5, 15.0, 15], ["TSLA", 4.0, 2.5, 2.8, 15], ["META", 6.0, 5.0, 5.2, 15], ["T-BILL", 20.0, 24.5, 23.8, 25], ["USDG", 4.5, 6.0, 5.8, null]];
    const X0 = 120, SC = 16, Y0 = 120, RH = 62;
    T(s, 30, 56, "TARGET WEIGHTS VS. CAPS", { style: "font-size:12px;fill:#777" });
    const stamp = label(s, 470, 56, "PROPOSED");
    for (let x = X0; x <= X0 + 30 * SC; x += 5 * SC) { S("line", { x1: x, y1: 90, x2: x, y2: Y0 + rows.length * RH, class: "gridl" }, s); T(s, x - 8, Y0 + rows.length * RH + 20, `${(x - X0) / SC}%`, { style: "font-size:10px;fill:#555" }); }
    const bars = rows.map(([n, now, prop, fin, cap], i) => {
      const y = Y0 + i * RH;
      T(s, 30, y + 22, n, { style: "font-size:13px;fill:#222" });
      S("rect", { x: X0, y: y + 6, width: now * SC, height: 8, fill: "#dcdcd7" }, s);
      const b = S("rect", { x: X0, y: y + 18, width: prop * SC, height: 14, fill: "#1a1a1a" }, s);
      b.style.transition = "width .6s cubic-bezier(.3,.7,.2,1), fill .3s";
      if (cap) { S("line", { x1: X0 + cap * SC, y1: y, x2: X0 + cap * SC, y2: y + 40, stroke: "#ef6b5a", "stroke-width": 2 }, s); }
      const v = T(s, X0 + 30 * SC + 14, y + 30, `${prop.toFixed(1)}%`, { style: "font-size:12px;fill:#555" });
      return { b, v, now, prop, fin, cap };
    });
    const gy = Y0 + rows.length * RH + 60;
    T(s, 30, gy, "SOLD TODAY", { style: "font-size:12px;fill:#777" });
    S("rect", { x: 140, y: gy - 12, width: 10 * SC * 2, height: 12, fill: "#ececE8" }, s);
    const turn = S("rect", { x: 140, y: gy - 12, width: 6 * SC * 2, height: 12, fill: "#1a1a1a" }, s); turn.style.transition = "width .6s, fill .3s";
    S("line", { x1: 140 + 5 * SC * 2, y1: gy - 20, x2: 140 + 5 * SC * 2, y2: gy + 4, stroke: "#ef6b5a", "stroke-width": 2 }, s);
    const tv = T(s, 140 + 10 * SC * 2 + 14, gy, "6.0% / 5.0%", { style: "font-size:12px;fill:#555" });
    const checks = S("g", { opacity: 0 }, s); checks.style.transition = "opacity .4s";
    let cx = 30;
    ["slippage ≤ 0.5%", "NAV drop ≤ 1.5%", "caps", "cash ≥ 2%", "turnover ≤ 5%"].forEach((c) => { S("rect", { x: cx, y: gy + 34, width: 10, height: 10, class: "sq-g" }, checks); T(checks, cx + 16, gy + 43, c, { style: "font-size:11px;fill:#222" }); cx += 16 + c.length * 7 + 22; });
    T(checks, 30, gy + 78, "NOTCH #1 · 0x53d066f8…e179ef · SIMULATED", { style: "font-size:11px;fill:#18a862" });
    function set(step) {
      document.querySelectorAll("#steps li").forEach((li) => li.classList.toggle("on", +li.dataset.step === step));
      stamp.querySelector("text").textContent = ["PROPOSED", "TRIMMED BY THE WARDEN", "PASSED · NOTCHED"][step];
      stamp.querySelector("rect").setAttribute("width", stamp.querySelector("text").textContent.length * 7.2 + 14);
      for (const r of bars) {
        const val = step === 0 ? r.prop : r.fin;
        r.b.setAttribute("width", val * SC);
        r.b.setAttribute("fill", step === 0 && r.cap && r.prop > r.cap ? "#ef6b5a" : step >= 1 && r.prop !== r.fin ? (step === 2 ? "#3fdc8c" : "#e7b04b") : "#1a1a1a");
        r.v.textContent = `${val.toFixed(1)}%`;
      }
      turn.setAttribute("width", (step === 0 ? 6 : 5) * SC * 2);
      turn.setAttribute("fill", step === 0 ? "#ef6b5a" : step === 1 ? "#e7b04b" : "#18a862");
      tv.textContent = step === 0 ? "6.0% / 5.0%" : "5.0% / 5.0%";
      checks.setAttribute("opacity", step === 2 ? 1 : 0);
    }
    let cur = -1, manual = false;
    const go = (n) => { if (n !== cur) { cur = n; set(n); } };
    document.querySelectorAll("#steps li").forEach((li) => (li.querySelector("button").onclick = () => { manual = true; go(+li.dataset.step); }));
    go(0);
    const sec = $("#why");
    addEventListener("scroll", () => {
      if (manual || innerWidth < 900) return;
      const r = sec.getBoundingClientRect(), p = (innerHeight * .5 - r.top) / r.height;
      go(Math.max(0, Math.min(2, Math.floor(p * 3.2))));
    }, { passive: true });
  })();

  // ------------------------------------------------------------------ ASCII tally stick (laws card)
  (function stickArt() {
    const cv = $("#stickArt"); let g = fit(cv); addEventListener("resize", () => { g = fit(cv); });
    const RAMP = " .-:=+*#%@";
    animate(cv, (t) => {
      const { ctx, w, h } = g; ctx.clearRect(0, 0, w, h);
      ctx.font = "9px 'Space Mono', monospace"; ctx.textBaseline = "top";
      const cw = 6, ch = 9, ang = -.62, ca = Math.cos(ang), sa = Math.sin(ang);
      const cx = w * .58, cy = h * .5, len = Math.max(w, h) * .46, rad = Math.min(w, h) * .09;
      const gap = 4 + Math.max(0, Math.sin(t * .6)) * 10;
      for (let y = 0; y < h; y += ch) for (let x = 0; x < w; x += cw) {
        const dx = x - cx, dy = y - cy;
        const u = dx * ca + dy * sa, v = -dx * sa + dy * ca;
        if (Math.abs(u) > len) continue;
        const half = v < 0 ? -1 : 1, vv = Math.abs(v) - gap / 2;
        if (vv < 0 || vv > rad) continue;
        const nu = (u + len) / (2 * len);
        let notch = false;
        for (let k = 0; k < 7; k++) { const nx = -len * .6 + k * len * .19, wd = 8 + (k % 3) * 5; if (Math.abs(u - nx) < wd - vv * .25 && vv < rad * .55) notch = true; }
        if (notch) continue;
        const shade = Math.min(.99, .25 + (1 - vv / rad) * .5 + (half > 0 ? .15 : 0) + vnoise(nu * 40, vv * .2) * .2);
        ctx.fillStyle = `rgba(20,30,28,${.25 + shade * .55})`;
        ctx.fillText(RAMP[(shade * RAMP.length) | 0], x, y);
      }
    }, 8);
  })();

  // ------------------------------------------------------------------ CTA field: dark ASCII hills
  (function ctaField() {
    const cv = $("#ctaField"); let g = fit(cv); addEventListener("resize", () => { g = fit(cv); });
    const RAMP = " .-:=+*#";
    animate(cv, (t) => {
      const { ctx, w, h } = g; ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h);
      ctx.font = "9px 'Space Mono', monospace"; ctx.textBaseline = "top";
      for (let y = 0; y < h; y += 9) for (let x = 0; x < w; x += 6) {
        const nx = x / w, ny = y / h;
        const ridge = .45 + Math.abs(nx - .5) * -.5 + fbm(nx * 3 + t * .01, 1.7) * .35;
        const edge = Math.abs(nx - .5) * 2;
        const d = ny - (1 - ridge) + edge * .35 - .2;
        if (d < 0) continue;
        const v = Math.min(.99, d * 1.6 * (.4 + edge) + fbm(nx * 12, ny * 12 + t * .03) * .2);
        ctx.fillStyle = `rgba(90,110,104,${.06 + v * .26})`;
        ctx.fillText(RAMP[(v * RAMP.length) | 0], x, y);
      }
    }, 6);
  })();

  // ------------------------------------------------------------------ reveal on scroll
  const rv = document.querySelectorAll(".intro, .grid3 .cell, .h2-wide, .card, .pin-text h2, .layers, .layer-list li, .cta-copy");
  rv.forEach((e) => e.classList.add("rv"));
  if ("IntersectionObserver" in window && !REDUCED) {
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: .12 });
    rv.forEach((e) => io.observe(e));
  } else rv.forEach((e) => e.classList.add("in"));
};
Promise.race([
  fetch("data/mainnet-cycles.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => { window.__mainnetLog = j; }),
  new Promise((ok) => setTimeout(ok, 2500)),
]).catch(() => {}).finally(__landing);
