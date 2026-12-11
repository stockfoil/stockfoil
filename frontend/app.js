// Agent desk: runs a scripted rebalance cycle through four agent workflows and the vault's checks.
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const fmt = (n, d = 1) => n.toFixed(d);
  const usd = (n) => "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ORDER = ["macro", "quant", "pm", "risk"];
  const KIND = { input: "Source", step: "Step", llm: "Model call", check: "Check", chain: "On-chain call" };

  // ------------------------------------------------------------------ state
  const S = {
    hold: HOLDINGS.map((h) => ({ ...h, prev: h.w })),
    nav: 12_480_000, supply: 12_000_000,
    used: 0, day: 1,
    tab: "macro", sel: null, running: false, follow: true,
    nodes: {}, // agent -> id -> {status, out}
    decisions: [], clock: 14 * 3600 + 2 * 60,
  };
  const resetNodes = () => { for (const a of ORDER) { S.nodes[a] = {}; for (const n of AGENTS[a].nodes) S.nodes[a][n.id] = { status: "idle", out: null }; } };
  resetNodes();
  const W = (sym) => S.hold.find((h) => h.sym === sym);

  // ------------------------------------------------------------------ the Risk agent: same rules as IndexVault
  function review(sc) {
    const checks = {};
    const sells = { ...sc.proposal.sells }, buys = { ...sc.proposal.buys };
    const notes = [];
    let verdict = "approve";

    if (sc.quant.stale) {
      checks.orc = { s: "fail", t: `${sc.quant.stale} price is 26 h old (limit ${LIMITS.maxAgeH} h). snapshot() needs every listed price, so the vault reverts with StalePrice(${sc.quant.stale}).` };
      verdict = "hold";
    } else checks.orc = { s: "pass", t: `All ${S.hold.length - 1} feeds updated within ${LIMITS.maxAgeH} h.` };

    if (sc.quant.slip > LIMITS.slippage) {
      checks.slip = { s: "fail", t: `Expected impact ${fmt(sc.quant.slip)}% is over the ${LIMITS.slippage}% limit. The vault would revert with Slippage(got, minOut).` };
      verdict = "hold";
    } else checks.slip = { s: "pass", t: `Expected impact ${fmt(sc.quant.slip)}%, limit ${LIMITS.slippage}%. minOut is set from the oracle price.` };

    // cap: clamp buys that push a stock over its cap; the excess stays in cash
    let capTrim = 0;
    for (const [sym, b] of Object.entries(buys)) {
      const h = W(sym); if (h.cash) continue;
      const cap = h.bill ? LIMITS.capBill : LIMITS.capStock;
      const after = h.w + b - (sells[sym] || 0);
      if (after > cap) { const cut = after - cap; buys[sym] = b - cut; capTrim += cut; notes.push(`${sym} would reach ${fmt(after)}%; trimmed to the ${cap}% cap`); }
    }
    if (capTrim > 0) { buys.USDG = (buys.USDG || 0) + capTrim; checks.cap = { s: "trim", t: notes.join(". ") + `. The extra ${fmt(capTrim)}% stays in cash.` }; if (verdict === "approve") verdict = "trim"; }
    else checks.cap = { s: "pass", t: `No stock goes above ${LIMITS.capStock}% (T-bills ${LIMITS.capBill}%).` };

    // turnover: basket assets sold today, cash deployment not counted
    const sold = Object.entries(sells).reduce((a, [s, v]) => a + (W(s).cash ? 0 : v), 0);
    const left = Math.max(0, LIMITS.turnover - S.used);
    let turnover = sold;
    if (sold > left + 1e-9) {
      if (left <= 1e-9) { checks.turn = { s: "fail", t: `Today's budget is spent (${fmt(S.used)}% of ${LIMITS.turnover}%). The vault would revert with DailyTurnover.` }; verdict = "hold"; turnover = 0; }
      else {
        const k = left / sold;
        for (const s in sells) sells[s] *= k; for (const s in buys) buys[s] *= k;
        turnover = left;
        checks.turn = { s: "trim", t: `Proposal sells ${fmt(sold)}% but only ${fmt(left)}% of today's ${LIMITS.turnover}% is left. Every leg scaled by ${fmt(k * 100, 0)}%.` };
        if (verdict === "approve") verdict = "trim";
      }
    } else checks.turn = { s: "pass", t: `Sells ${fmt(sold)}% of NAV; ${fmt(left)}% of today's ${LIMITS.turnover}% budget is left.` };

    const cashAfter = W("USDG").w + (buys.USDG || 0) - (sells.USDG || 0);
    checks.cash = cashAfter >= LIMITS.minCash ? { s: "pass", t: `Cash after trades ${fmt(cashAfter)}% (floor ${LIMITS.minCash}%).` } : { s: "fail", t: `Cash would fall to ${fmt(cashAfter)}%, under the ${LIMITS.minCash}% floor.` };
    if (checks.cash.s === "fail") verdict = "hold";

    return { verdict, checks, sells, buys, sold, turnover: verdict === "hold" ? 0 : turnover };
  }

  const legs = (o) => Object.entries(o).filter(([, v]) => v > 0.001).map(([s, v]) => `${s} ${fmt(v)}%`).join(", ") || "none";

  // ------------------------------------------------------------------ node outputs (inspector)
  function outputs(agent, id, sc, r) {
    const m = sc.macro, q = sc.quant;
    const T = {
      macro: {
        fred: [["CPI", m.cpi]], fomc: [["FOMC", m.fomc]], sec: [["Filings", m.sec]], news: [["Headlines", m.news]],
        norm: [["Sources kept", "4 of 4"], ["Oldest item", "6 h"]],
        llm: [["Read", sc.debate.macroSays]],
        score: [["Risk score", `${fmt(m.score, 2)} (${m.label})`], ["Bias", m.bias]],
        out: [["Sent to the Steward", `score ${fmt(m.score, 2)}, ${m.bias}`]],
      },
      quant: {
        px: [["Feeds read", `${S.hold.length - 1} listed tokens`]], seq: [["Sequencer", "no uptime feed on Robinhood Chain; price age is the guard"]],
        depth: [["Depth", q.depth]],
        fresh: q.stale ? [["Stale", `${q.stale}: last update 26 h ago`], ["Others", "fresh"]] : [["All feeds", `updated within ${LIMITS.maxAgeH} h`]],
        ind: [["Volatility", q.vol], ["RSI", q.rsi]], corr: [["Correlation", q.corr]],
        route: [["Expected impact", `${fmt(q.slip)}% at proposed size`]],
        sig: [["Signal", q.signal]],
        out: [["Sent to the Steward", q.signal]],
      },
      pm: {
        inM: [["Macro", `${fmt(m.score, 2)} ${m.label}`]], inQ: [["Quant", q.signal]],
        hold: [["Snapshot", S.hold.slice(0, 4).map((h) => `${h.sym} ${fmt(h.w)}%`).join(", ") + " …"]],
        opt: [["Sells", legs(sc.proposal.sells)], ["Buys", legs(sc.proposal.buys)]],
        deb: [["Proposal", sc.debate.pmSays]],
        risk: r ? [["Verdict", r.verdict], ["Final sells", legs(r.sells)], ["Final buys", legs(r.buys)]] : null,
        tx: r && r.verdict !== "hold" ? [["Trades", Object.keys(r.sells).length + Object.keys(r.buys).length + " legs via allow-listed adapter"], ["minOut", "oracle value − 0.5%"]] : [["Skipped", "nothing to trade"]],
        sign: r && r.verdict !== "hold" ? [["Key", "the Steward's executor key; can only call rebalance()"]] : [["Skipped", "no transaction"]],
        reb: r && r.verdict !== "hold" ? [["Checks", "slippage, value loss, caps, cash, turnover: all pass"], ["Turnover", `${fmt(r.turnover)}% of NAV`]] : [["Skipped", "not called"]],
        reg: r && r.verdict !== "hold" ? [["Stored", "rationale hash, NAV before/after, turnover"]] : [["Skipped", "no on-chain record; the hold is logged off-chain"]],
      },
      risk: {
        prop: [["Sells", legs(sc.proposal.sells)], ["Buys", legs(sc.proposal.buys)]],
        lim: [["Read", `cap ${LIMITS.capStock}% · turnover ${LIMITS.turnover}%/day · slippage ${LIMITS.slippage}% · cash ≥ ${LIMITS.minCash}%`]],
        orc: r && [["Result", r.checks.orc.t]], cap: r && [["Result", r.checks.cap.t]], turn: r && [["Result", r.checks.turn.t]],
        slip: r && [["Result", r.checks.slip.t]], cash: r && [["Result", r.checks.cash.t]],
        verdict: r && [["Verdict", r.verdict.toUpperCase()], ["Turnover used", `${fmt(r.turnover)}%`]],
        out: r && [["Final", r.verdict === "hold" ? "hold: no trades" : `sell ${legs(r.sells)}; buy ${legs(r.buys)}`]],
      },
    };
    return (T[agent] && T[agent][id]) || null;
  }

  const DESC = {
    macro: { fred: "Pulls the latest CPI and rate series.", fomc: "Next Fed meeting and what futures price for it.", sec: "New 8-K and 10-Q filings for basket names.", news: "Headlines from a fixed list of feeds.", norm: "Drops duplicates and anything older than the last cycle.", llm: "A model reads the cleaned inputs and writes a short macro view.", score: "Maps the view to a 0–1 risk score and a sector bias.", out: "Hands the score and bias to the Steward." },
    quant: { px: "Reads each stock token's Chainlink feed.", seq: "Robinhood Chain publishes no sequencer uptime feed, so price age is the guard.", depth: "Quotes pool depth to size trades.", fresh: "Refuses any price older than the asset's max age.", ind: "Volatility, RSI and ATR per name.", corr: "How much the basket moves together.", route: "Expected price impact at the proposed size.", sig: "Momentum and volatility flags.", out: "Hands signals and the route to the Steward." },
    pm: { inM: "Macro score and bias.", inQ: "Quant signals and route.", hold: "Current weights from the vault's snapshot().", opt: "Turns both reports into target weights.", deb: "A model writes the case for the trade; the transcript becomes the rationale.", risk: "Sends the proposal to the Warden and waits.", tx: "Builds swap legs. minOut comes from the oracle, not from the model.", sign: "Signs with the executor key. That key can call rebalance() and nothing else.", reb: "The vault runs its own checks and reverts on any breach.", reg: "Stores the rationale hash next to the trades." },
    risk: { prop: "Target weights from the Steward.", lim: "Reads the current limits from GuardrailController.", orc: "Every listed price must be fresh or NAV can't be computed.", cap: "No stock above 15% (T-bills 25%).", turn: "Basket assets sold today stay within 5% of NAV.", slip: "Expected fill must be within 0.5% of the oracle price.", cash: "At least 2% stays in USDG for withdrawals.", verdict: "Approve, trim to fit, or hold.", out: "Sends the final weights back to the Steward." },
  };

  // ------------------------------------------------------------------ render: tabs, pipeline, canvas
  const tabsEl = $("#agentTabs"), pipeEl = $("#pipeline");
  function agentStatus(a) {
    const st = Object.values(S.nodes[a]).map((n) => n.status);
    if (st.includes("run")) return "run";
    if (st.includes("block")) return "block";
    if (st.includes("warn")) return "warn";
    if (st.every((s) => s === "done" || s === "skip" || s === "warn") && st.some((s) => s === "done")) return "done";
    return "idle";
  }
  function drawTabs() {
    tabsEl.innerHTML = "";
    for (const a of ORDER) {
      const b = el("button", "tab", `<i class="dot ${agentStatus(a)}"></i><span>${AGENTS[a].name}</span><small>${AGENTS[a].alias}</small>`);
      b.type = "button"; b.setAttribute("role", "tab"); b.id = "tab-" + a;
      b.setAttribute("aria-selected", S.tab === a); b.tabIndex = S.tab === a ? 0 : -1;
      b.onclick = () => { S.follow = !S.running; setTab(a); };
      b.onkeydown = (e) => {
        const i = ORDER.indexOf(a);
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); const n = ORDER[(i + (e.key === "ArrowRight" ? 1 : 3)) % 4]; setTab(n); $("#tab-" + n).focus(); }
      };
      tabsEl.append(b);
    }
  }
  const PIPE = [
    { a: "macro", t: "The Almanac", s: "reads the weather" }, { a: "quant", t: "The Measurer", s: "reads the prices" },
    { a: "pm", t: "The Steward", s: "proposes" }, { a: "risk", t: "The Warden", s: "approve · trim · hold" },
    { a: "pm", n: "reb", t: "The stick", s: "rebalance()" }, { a: "pm", n: "reg", t: "The notch", s: "record()" },
  ];
  function drawPipe() {
    pipeEl.innerHTML = "";
    PIPE.forEach((p, i) => {
      const st = p.n ? S.nodes.pm[p.n].status : (p.a === "pm" ? pmProposalStatus() : agentStatus(p.a));
      const li = el("li", `stage ${st}${i >= 4 ? " chain" : ""}`);
      const b = el("button", null, `<span class="n">${i + 1}</span><span class="t">${p.t}</span><span class="s">${p.s}</span>`);
      b.type = "button"; b.onclick = () => { S.follow = !S.running; setTab(p.a); if (p.n) select(p.a, p.n); };
      li.append(b); pipeEl.append(li);
    });
  }
  function pmProposalStatus() {
    const n = S.nodes.pm; const ids = ["inM", "inQ", "hold", "opt", "deb"];
    if (ids.some((i) => n[i].status === "run")) return "run";
    return ids.every((i) => n[i].status === "done") ? "done" : "idle";
  }

  let COLW = 196; const ROWH = 84, NW = 160, NH = 60, PAD = 28;
  const canvas = $("#canvas"), nodesEl = $("#nodes"), edgesEl = $("#edges");
  function pos(n) { return { x: PAD + n.col * COLW, y: PAD + n.row * ROWH }; }
  function drawCanvas() {
    const ag = AGENTS[S.tab];
    $("#wfTitle").textContent = "The " + ag.name + "'s workflow";
    $("#wfRole").textContent = ag.role;
    const maxC = Math.max(...ag.nodes.map((n) => n.col)), maxR = Math.max(...ag.nodes.map((n) => n.row));
    COLW = Math.max(186, Math.min(240, (canvas.clientWidth - PAD * 2 - NW) / maxC));
    const w = PAD * 2 + maxC * COLW + NW, h = PAD * 2 + maxR * ROWH + NH;
    nodesEl.style.width = w + "px"; nodesEl.style.height = h + "px";
    edgesEl.setAttribute("width", w); edgesEl.setAttribute("height", h); edgesEl.setAttribute("viewBox", `0 0 ${w} ${h}`);
    nodesEl.innerHTML = ""; edgesEl.innerHTML = "";
    const byId = Object.fromEntries(ag.nodes.map((n) => [n.id, n]));
    for (const [a, b] of ag.edges) {
      const p = pos(byId[a]), q = pos(byId[b]);
      const x1 = p.x + NW, y1 = p.y + NH / 2, x2 = q.x, y2 = q.y + NH / 2, dx = Math.max(40, (x2 - x1) / 2);
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`);
      const sa = S.nodes[S.tab][a].status, sb = S.nodes[S.tab][b].status;
      path.setAttribute("class", "edge " + (sb === "run" ? "flow" : sb === "block" ? "blocked" : sb === "skip" ? "skip" : (sa === "done" || sa === "warn") && sb !== "idle" ? "done" : ""));
      edgesEl.append(path);
    }
    for (const n of ag.nodes) {
      const st = S.nodes[S.tab][n.id];
      const p = pos(n);
      const b = el("button", `node ${n.kind} ${st.status}${S.sel === n.id ? " sel" : ""}`,
        `<span class="ico" aria-hidden="true">${ICON[n.kind]}</span><span class="lbl"><b>${esc(n.label)}</b><small>${esc(n.sub)}</small></span><span class="state" aria-hidden="true"></span>`);
      b.type = "button"; b.style.left = p.x + "px"; b.style.top = p.y + "px";
      b.setAttribute("aria-label", `${n.label}, ${KIND[n.kind]}, ${statusWord(st.status)}`);
      b.onclick = () => select(S.tab, n.id);
      nodesEl.append(b);
    }
  }
  const statusWord = (s) => ({ idle: "waiting", run: "running", done: "done", warn: "trimmed", block: "stopped", skip: "skipped" })[s];
  const ICON = {
    input: '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/></svg>',
    step: '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h10M4 18h6"/></svg>',
    llm: '<svg viewBox="0 0 24 24"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 17l.8 2.2L22 20l-2.2.8L19 23l-.8-2.2L16 20l2.2-.8z"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    chain: '<svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>',
  };

  function setTab(a) { if (S.tab !== a) { S.tab = a; S.sel = null; canvas.scrollLeft = 0; } drawTabs(); drawCanvas(); drawInspector(); }
  function select(a, id) { if (S.tab !== a) setTab(a); S.sel = id; drawCanvas(); drawInspector(); }

  function drawInspector() {
    const ag = AGENTS[S.tab];
    const n = ag.nodes.find((x) => x.id === S.sel);
    const body = $("#insBody");
    if (!n) { $("#insTitle").textContent = "Select a node"; $("#insKind").textContent = "Click any step in the workflow to see what goes in and what comes out."; body.innerHTML = ""; return; }
    const st = S.nodes[S.tab][n.id];
    $("#insTitle").textContent = n.label;
    $("#insKind").innerHTML = `<span class="chip ${n.kind}">${KIND[n.kind]}</span> <span class="chip st ${st.status}">${statusWord(st.status)}</span>`;
    let h = `<p class="desc">${esc(DESC[S.tab][n.id] || "")}</p>`;
    if (st.out) h += `<dl class="kv">${st.out.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;
    else h += `<p class="muted small">No output yet. Run a cycle.</p>`;
    body.innerHTML = h;
  }

  // ------------------------------------------------------------------ holdings, header, log
  function drawWeights(flash) {
    const ul = $("#weights"); ul.innerHTML = "";
    const scale = 26;
    for (const h of S.hold) {
      const cap = h.cash ? null : h.bill ? LIMITS.capBill : LIMITS.capStock;
      const d = h.w - h.prev;
      const li = el("li", `w${h.cash ? " cash" : ""}${h.bill ? " bill" : ""}`);
      li.innerHTML = `<span class="sym">${h.sym}<small>${esc(h.name)}</small></span>
        <span class="bar" aria-hidden="true"><i style="width:${(h.w / scale) * 100}%"></i>${cap ? `<b class="cap" style="left:${(cap / scale) * 100}%" title="cap ${cap}%"></b>` : `<b class="floor" style="left:${(LIMITS.minCash / scale) * 100}%" title="floor ${LIMITS.minCash}%"></b>`}</span>
        <span class="val">${fmt(h.w)}%${Math.abs(d) > 0.001 && flash ? `<em class="${d > 0 ? "up" : "down"}">${d > 0 ? "+" : "−"}${fmt(Math.abs(d))}</em>` : ""}</span>`;
      li.setAttribute("aria-label", `${h.name} ${fmt(h.w)} percent${cap ? `, cap ${cap}` : ""}`);
      ul.append(li);
    }
  }
  function drawHeader() {
    $("#nav").textContent = usd(S.nav);
    $("#navPs").textContent = "$" + (S.nav / S.supply).toFixed(4);
    $("#turnTop").textContent = fmt(S.used);
    $("#dayNo").textContent = S.day;
  }
  function drawLog() {
    const tb = $("#logBody");
    if (!S.decisions.length) return;
    tb.innerHTML = "";
    for (const d of [...S.decisions].reverse()) {
      const tr = el("tr", d.fresh ? "fresh" : "");
      tr.innerHTML = `<td>${d.id == null ? "—" : d.id}</td><td>${esc(d.name)}<small>day ${d.day}</small></td><td><span class="chip v ${d.verdict}">${d.verdict === "hold" ? "held, not sent" : d.verdict === "trim" ? "trimmed, sent" : "approved, sent"}</span></td><td class="num">${fmt(d.turnover)}%</td><td class="num">${usd(d.before)} → ${usd(d.after)}</td><td class="hash"><code title="${d.hash}">${d.hash.slice(0, 10)}…${d.hash.slice(-6)}</code><button type="button" class="copy" data-h="${d.hash}" aria-label="Copy hash">Copy</button></td>`;
      tb.append(tr); d.fresh = false;
    }
  }
  $("#logBody").addEventListener("click", async (e) => {
    const b = e.target.closest(".copy"); if (!b) return;
    try { await navigator.clipboard.writeText(b.dataset.h); b.textContent = "Copied"; } catch { b.textContent = "Select it"; }
    setTimeout(() => (b.textContent = "Copy"), 1400);
  });

  // ------------------------------------------------------------------ transcript
  const tx = $("#transcript");
  function clock() { S.clock += 7 + Math.floor(Math.random() * 20); const t = S.clock; return [t / 3600, (t / 60) % 60, t % 60].map((v) => String(Math.floor(v)).padStart(2, "0")).join(":"); }
  function say(who, text, cls = "") {
    if (tx.querySelector(".empty")) tx.innerHTML = "";
    const name = who === "sys" ? "The stick" : "The " + AGENTS[who].name;
    const li = el("li", `msg ${who} ${cls}`, `<header><b>${name}</b><time>${clock()} UTC</time></header><p>${esc(text)}</p>`);
    tx.append(li); tx.scrollTo({ top: tx.scrollHeight, behavior: REDUCED ? "auto" : "smooth" });
    return text;
  }

  // ------------------------------------------------------------------ run a cycle
  const sleep = (ms) => new Promise((r) => setTimeout(r, REDUCED ? 0 : ms));
  const speed = () => Number($("#speed").value);
  async function step(agent, ids, sc, r, final = {}) {
    if (S.follow && S.tab !== agent) setTab(agent);
    for (const id of ids) S.nodes[agent][id].status = "run";
    redraw(); follow(agent, ids); await sleep(900 / speed());
    for (const id of ids) {
      S.nodes[agent][id].status = final[id] || "done";
      S.nodes[agent][id].out = outputs(agent, id, sc, r);
    }
    if (S.tab === agent && !S.sel) S.sel = ids[ids.length - 1];
    redraw(); await sleep(250 / speed());
  }
  // keep the running node in view when a workflow is wider than the canvas
  function follow(agent, ids) {
    if (S.tab !== agent) return;
    const n = AGENTS[agent].nodes.find((x) => x.id === ids[0]);
    const x = pos(n).x, w = canvas.clientWidth;
    if (x + NW + PAD > canvas.scrollLeft + w || x < canvas.scrollLeft) canvas.scrollTo({ left: Math.max(0, x - w / 2 + NW / 2), behavior: REDUCED ? "auto" : "smooth" });
  }
  function redraw() { drawTabs(); drawPipe(); drawCanvas(); drawInspector(); }

  async function run() {
    if (S.running) return;
    const sc = SCENARIOS.find((s) => s.id === $("#scenario").value);
    S.running = true; S.follow = true; S.sel = null; resetNodes();
    const btn = $("#runBtn"); btn.disabled = true; btn.querySelector("span").textContent = "Running…";
    tx.innerHTML = ""; $("#debMeta").textContent = `${sc.name} · day ${S.day}`;
    const lines = [];

    await step("macro", ["fred", "fomc", "sec", "news"], sc); await step("macro", ["norm"], sc);
    await step("macro", ["llm"], sc); lines.push(say("macro", sc.debate.macroSays));
    await step("macro", ["score"], sc); await step("macro", ["out"], sc);

    await step("quant", ["px", "seq", "depth"], sc);
    await step("quant", ["fresh"], sc, null, sc.quant.stale ? { fresh: "warn" } : {});
    await step("quant", ["ind", "corr", "route"], sc); await step("quant", ["sig"], sc);
    lines.push(say("quant", sc.debate.quantSays)); await step("quant", ["out"], sc);

    await step("pm", ["inM", "inQ", "hold"], sc); await step("pm", ["opt"], sc);
    await step("pm", ["deb"], sc); lines.push(say("pm", sc.debate.pmSays));

    const r = review(sc);
    await step("risk", ["prop", "lim"], sc, r);
    const fin = {}; for (const k of ["orc", "cap", "turn", "slip", "cash"]) fin[k] = r.checks[k].s === "fail" ? "block" : r.checks[k].s === "trim" ? "warn" : "done";
    await step("risk", ["orc", "cap", "turn", "slip", "cash"], sc, r, fin);
    const bad = Object.values(r.checks).filter((c) => c.s !== "pass").map((c) => c.t);
    lines.push(say("risk", r.verdict === "approve" ? "All five checks pass. Approved as proposed." : (r.verdict === "trim" ? "Approved with changes. " : "Hold. ") + bad.join(" "), r.verdict));
    await step("risk", ["verdict"], sc, r, { verdict: r.verdict === "hold" ? "block" : r.verdict === "trim" ? "warn" : "done" });
    await step("risk", ["out"], sc, r);

    const before = S.nav;
    if (r.verdict === "hold") {
      await step("pm", ["risk"], sc, r, { risk: "block" });
      for (const id of ["tx", "sign", "reb", "reg"]) { S.nodes.pm[id].status = "skip"; S.nodes.pm[id].out = outputs("pm", id, sc, r); }
      redraw();
      lines.push(say("pm", "Holding. Nothing is signed, so nothing reaches the chain. I'll re-run next cycle."));
    } else {
      await step("pm", ["risk"], sc, r, { risk: r.verdict === "trim" ? "warn" : "done" });
      lines.push(say("pm", `Accepting the Warden's version: sell ${legs(r.sells)}; buy ${legs(r.buys)}.`));
      await step("pm", ["tx"], sc, r); await step("pm", ["sign"], sc, r); await step("pm", ["reb"], sc, r);
      // apply
      for (const h of S.hold) h.prev = h.w;
      for (const [s, v] of Object.entries(r.sells)) W(s).w -= v;
      for (const [s, v] of Object.entries(r.buys)) W(s).w += v;
      const cost = (r.sold > 0 ? r.turnover : Object.values(r.buys).reduce((a, b) => a + b, 0)) / 100 * S.nav * (sc.quant.slip / 100) * 0.5;
      S.nav -= cost; W("USDG").w -= 0; S.used += r.turnover;
      lines.push(say("sys", `rebalance() passed: no stock above ${LIMITS.capStock}%, ${fmt(S.used)}% of the ${LIMITS.turnover}% daily turnover used, NAV change ${(-cost / before * 100).toFixed(3)}%.`, "ok"));
      await step("pm", ["reg"], sc, r);
    }
    const hash = await sha(JSON.stringify({ scenario: sc.id, day: S.day, lines }));
    const id = r.verdict === "hold" ? null : S.decisions.filter((d) => d.id != null).length;
    S.decisions.push({ id, name: sc.name, day: S.day, verdict: r.verdict, turnover: r.turnover, before, after: S.nav, hash, fresh: true });
    drawWeights(r.verdict !== "hold"); drawHeader(); drawLog(); drawPipe();
    S.running = false; btn.disabled = false; btn.querySelector("span").textContent = "Run cycle";
    S.follow = true;
  }
  async function sha(s) {
    try { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return "0x" + [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join(""); }
    catch { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return "0x" + h.toString(16).padStart(64, "0"); }
  }

  // ------------------------------------------------------------------ guardrail tester (mirrors IndexVault.rebalance order)
  const SL = [
    { id: "caller", label: "Caller", type: "select", opts: [["pm", "The Steward's key"], ["other", "Any other address"]], def: "pm" },
    { id: "adapter", label: "Swap adapter", type: "select", opts: [["ok", "Allow-listed adapter"], ["rogue", "Unknown contract"]], def: "ok" },
    { id: "age", label: "Oldest price age", unit: "h", min: 0, max: 48, step: 1, def: 2 },
    { id: "slip", label: "Fill vs oracle price", unit: "% worse", min: 0, max: 3, step: 0.1, def: 0.4 },
    { id: "loss", label: "NAV drop across all trades", unit: "%", min: 0, max: 3, step: 0.1, def: 0.2 },
    { id: "nvda", label: "NVDA weight after trades", unit: "%", min: 0, max: 25, step: 0.5, def: 13.5 },
    { id: "cash", label: "Cash after trades", unit: "%", min: 0, max: 10, step: 0.5, def: 4.5 },
    { id: "turn", label: "Sold today, including this trade", unit: "% of NAV", min: 0, max: 10, step: 0.5, def: 2 },
  ];
  const form = $("#sliders");
  function buildSliders() {
    form.innerHTML = "";
    for (const s of SL) {
      const row = el("div", "sl");
      if (s.type === "select") {
        row.innerHTML = `<label for="t-${s.id}">${s.label}</label><select id="t-${s.id}">${s.opts.map(([v, t]) => `<option value="${v}"${v === s.def ? " selected" : ""}>${t}</option>`).join("")}</select>`;
      } else {
        row.innerHTML = `<label for="t-${s.id}">${s.label}</label><div class="rng"><input type="range" id="t-${s.id}" min="${s.min}" max="${s.max}" step="${s.step}" value="${s.def}"><output for="t-${s.id}" id="o-${s.id}"></output></div>`;
      }
      form.append(row);
    }
    form.addEventListener("input", test); test();
  }
  function test() {
    const v = (id) => $("#t-" + id).value, n = (id) => Number(v(id));
    for (const s of SL) if (!s.type) $("#o-" + s.id).textContent = `${n(s.id)}${s.unit.startsWith("%") ? "" : " "}${s.unit}`;
    const C = [
      { t: "Only the executor can call", ok: v("caller") === "pm", err: "NotExecutor()", why: "Any other address is refused before anything else runs." },
      { t: `Prices fresh (≤ ${LIMITS.maxAgeH} h)`, ok: n("age") <= LIMITS.maxAgeH, err: "StalePrice(token)", why: "NAV can't be valued with an old price." },
      { t: "Adapter is allow-listed", ok: v("adapter") === "ok", err: "AdapterNotAllowed(adapter)", why: "The executor can't route funds through a contract of its choosing." },
      { t: `Each fill within ${LIMITS.slippage}% of oracle`, ok: n("slip") <= LIMITS.slippage, err: "Slippage(got, minOut)", why: "minOut is set from Chainlink, not from the model." },
      { t: "NAV drop ≤ 1.5% per rebalance", ok: n("loss") <= 1.5, err: "ValueLoss(before, after)", why: "Catches many small losing fills that each pass alone." },
      { t: `NVDA ≤ ${LIMITS.capStock}%`, ok: n("nvda") <= LIMITS.capStock || n("nvda") <= 13.5, err: "ConcentrationCap(NVDA, w, 1500)", why: "Above the cap is refused if this rebalance raised it." },
      { t: `Cash ≥ ${LIMITS.minCash}%`, ok: n("cash") >= LIMITS.minCash || n("cash") >= 4.5, err: "CashBuffer(w, 200)", why: "Keeps withdrawals payable without selling." },
      { t: `Sold today ≤ ${LIMITS.turnover}% of NAV`, ok: n("turn") <= LIMITS.turnover, err: "DailyTurnover(used, 500)", why: "Caps how fast the agents can rotate the basket." },
    ];
    const first = C.find((c) => !c.ok);
    const ul = $("#verdicts"); ul.innerHTML = "";
    let reached = true;
    for (const c of C) {
      const li = el("li", !reached ? "unreached" : c.ok ? "pass" : "fail");
      li.innerHTML = `<span class="mk" aria-hidden="true"></span><span><b>${c.t}</b><small>${c.ok || !reached ? c.why : `reverts with <code>${c.err}</code>`}</small></span>`;
      li.setAttribute("aria-label", `${c.t}: ${!reached ? "not reached" : c.ok ? "passes" : "fails"}`);
      ul.append(li);
      if (!c.ok) reached = false;
    }
    const line = $("#verdictLine");
    line.className = "verdict-line " + (first ? "fail" : "pass");
    line.innerHTML = first
      ? `<b>rebalance() reverts</b> with <code>${first.err}</code>. The whole transaction rolls back; no token moves.`
      : `<b>rebalance() succeeds.</b> Every check passes and the decision is recorded.`;
  }
  $("#resetTest").onclick = () => { for (const s of SL) $("#t-" + s.id).value = s.def; test(); };

  // ------------------------------------------------------------------ boot
  const sel = $("#scenario");
  for (const s of SCENARIOS) sel.append(new Option(s.name, s.id));
  const blurb = $("#scBlurb");
  const showBlurb = () => (blurb.textContent = SCENARIOS.find((s) => s.id === sel.value).blurb);
  sel.onchange = showBlurb; showBlurb();
  $("#runBtn").onclick = run;
  $("#nextDay").onclick = () => { if (S.running) return; S.day++; S.used = 0; S.clock = 14 * 3600 + 2 * 60; for (const h of S.hold) h.prev = h.w; drawHeader(); drawWeights(false); };
  const fromHash = location.hash.slice(1);
  if (ORDER.includes(fromHash)) { S.tab = fromHash; document.querySelector(".wf").scrollIntoView(); }
  drawTabs(); drawPipe(); drawCanvas(); drawInspector(); drawWeights(false); drawHeader(); buildSliders();
  let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(drawCanvas, 120); });

  // scroll progress (fallback for browsers without scroll-driven animations)
  if (!CSS.supports("animation-timeline: scroll()")) {
    const bar = $(".progress");
    addEventListener("scroll", () => { const h = document.documentElement; bar.style.transform = `scaleX(${h.scrollTop / Math.max(1, h.scrollHeight - h.clientHeight)})`; }, { passive: true });
  }
})();
