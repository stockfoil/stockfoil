// "Live cycles": the clerks' real decisions (Claude + FRED + market data). The daily job on the server publishes
// data/mainnet-cycles.json (reviewing the real mainnet vault); the older simulated log is the fallback.
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const usd = (n) => "$" + Math.round(n).toLocaleString("en-US");
  const word = { approve: "approved", trim: "trimmed", hold: "held" };
  const load = (u) => fetch(u, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  load("data/mainnet-cycles.json").then((m) => (m && m.cycles && m.cycles.length ? m : load("data/cycles.json"))).then((log) => {
    if (!log || !log.cycles || !log.cycles.length) {
      $("#liveSrc").textContent = "No live cycle published yet.";
      $("#liveList").innerHTML = '<li class="live-empty">When the clerks run, their real transcripts appear here.</li>';
      return;
    }
    const when = (t) => (t ? new Date(t).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "time not recorded");
    $("#liveSrc").textContent = `${log.source}. Updated ${when(log.generatedAt)}.`;
    $("#liveCount").textContent = `${log.cycles.length} cycle${log.cycles.length > 1 ? "s" : ""}`;
    const list = $("#liveList");
    log.cycles.forEach((c, i) => {
      const li = document.createElement("li");
      li.innerHTML = `<button type="button"><b>${esc(c.label)}</b><span class="chip v ${c.verdict}">${word[c.verdict] || c.verdict}${c.applied ? "" : ", not applied"}</span>
        <small>${log.vault.chainId ? "" : `day ${c.day} · `}${when(c.recordedAt)} · turnover ${c.turnoverPct}% · ${c.rationaleHash.slice(0, 10)}…${c.rationaleHash.slice(-6)}</small></button>`;
      li.querySelector("button").onclick = () => show(i);
      list.append(li);
    });
    function show(i) {
      const c = log.cycles[i];
      list.querySelectorAll("button").forEach((b, k) => b.setAttribute("aria-current", k === i));
      $("#liveTranscript").innerHTML = c.transcript.map((m) => {
        const who = m.clerk === "IndexVault" ? "sys" : { Almanac: "macro", Measurer: "quant", Steward: "pm", Warden: "risk" }[m.clerk] || "";
        const cls = m.clerk === "Warden" ? ` ${c.verdict}` : m.clerk === "IndexVault" ? " ok" : "";
        return `<li class="msg ${who}${cls}"><header><b>${esc(m.clerk === "IndexVault" ? "The stick" : "The " + m.clerk)}</b><time>${esc(m.role)}</time></header><p>${esc(m.text)}</p></li>`;
      }).join("");
    }
    show(0);
    const v = log.vault;
    $("#liveVault").textContent = v.chainId
      ? `Mainnet vault: NAV ${usd(v.navUsd)} · ${v.navPerShare} USDG per sfIDX · ${v.usedTurnoverPct}% of 5% sold today`
      : `NAV ${usd(v.navUsd)} · ${v.navPerShare} per sfIDX · day ${v.day} · ${v.usedTurnoverPct}% of 5% sold today · Almanac ${v.macro.score} (${v.macro.label})`;
    $("#liveWeights").innerHTML = v.weights.map((w) => `<li class="w"><span class="sym">${esc(w.sym)}</span><span class="bar" aria-hidden="true"><i style="width:${(w.weightPct / 26) * 100}%"></i></span><span class="val">${w.weightPct.toFixed(1)}%</span></li>`).join("");
  }).catch(() => { $("#liveSrc").textContent = "Couldn't load the live log."; });
})();
