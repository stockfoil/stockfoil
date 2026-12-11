/* Match the halves: re-hash the published reasoning in the browser (SHA-256, Web Crypto) and compare it with the
   rationale hash stored in DecisionRegistry on chain (read through /api/chain/decision/:id). */
(() => {
  const $ = (id) => document.getElementById(id);
  const EXPLORER = "https://robinhoodchain.blockscout.com";
  let cycles = [], cur = null, original = "";
  const hex = (buf) => "0x" + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : ms));
  const step = (n, state) => { const li = document.querySelector(`#vfSteps li[data-s="${n}"]`); li.className = state; };
  const reset = () => { [1, 2, 3, 4].forEach((n) => step(n, "")); $("vf2").textContent = "—"; $("vf3").textContent = "—"; $("vfStamp").hidden = true; };
  const steward = (c) => (c.transcript.find((t) => t.clerk === "Steward") || {}).text || "";

  async function run(editText) {
    if (!cur) return; reset(); $("vfRun").disabled = true;
    try {
      step(1, "busy"); await sleep(450);
      const tr = cur.transcript.filter((t) => t.clerk !== "IndexVault").map((t) => ({ ...t }));
      if (editText != null) { const i = tr.findIndex((t) => t.clerk === "Steward"); if (i >= 0) tr[i].text = editText; }
      const words = tr.reduce((a, t) => a + t.text.split(/\s+/).length, 0);
      $("vf1").textContent = `${tr.length} statements from ${[...new Set(tr.map((t) => t.clerk))].join(", ")}, ${words.toLocaleString("en-US")} words${editText != null ? ", with your edit" : ""}.`;
      step(1, "ok"); step(2, "busy"); await sleep(500);
      const mine = await sha(JSON.stringify({ scenario: cur.label, day: cur.day, transcript: tr }));
      $("vf2").textContent = mine; step(2, "ok"); step(3, "busy");
      const r = await fetch(`/api/chain/decision/${cur.registryId}`, { cache: "no-store" }); const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not read the registry.");
      await sleep(300);
      $("vf3").textContent = d.rationaleHash;
      $("vf3t").innerHTML = `Decision #${d.id} in <a href="${EXPLORER}/address/${d.registry}" target="_blank" rel="noopener">DecisionRegistry</a>, stored ${d.timestamp.slice(0, 16).replace("T", " ")} UTC${cur.txUrl ? ` in <a href="${cur.txUrl}" target="_blank" rel="noopener">this transaction</a>` : ""}.`;
      step(3, "ok"); step(4, "busy"); await sleep(450);
      const ok = mine.toLowerCase() === d.rationaleHash.toLowerCase();
      $("vf4").textContent = ok ? "Every character of the published reasoning is what was stored on chain when the rebalance ran." : "The hash of these words is not the one on chain: this text is not what the clerks wrote.";
      step(4, ok ? "ok" : "bad");
      const st = $("vfStamp"); st.className = "vf-stamp " + (ok ? "ok" : "bad"); st.textContent = ok ? "The halves match" : "The halves don't match"; st.hidden = false;
    } catch (e) { $("vf4").textContent = e.message; step(4, "bad"); }
    finally { $("vfRun").disabled = false; }
  }

  function choose(i) { cur = cycles[i]; original = steward(cur); $("vfEdit").value = original; reset(); $("vf1").textContent = "The clerks' words for this cycle, from stockfoil.org/data/mainnet-cycles.json."; }
  $("vfSel").addEventListener("change", (e) => choose(Number(e.target.value)));
  $("vfRun").addEventListener("click", () => run());
  $("vfCheat").addEventListener("click", () => run($("vfEdit").value));
  $("vfReset").addEventListener("click", () => { $("vfEdit").value = original; run(); });

  fetch("data/mainnet-cycles.json", { cache: "no-store" }).then((r) => r.json()).then((log) => {
    cycles = (log.cycles || []).filter((c) => c.registryId != null);
    if (!cycles.length) { $("vfSel").innerHTML = "<option>No rebalance on chain yet</option>"; $("vfRun").disabled = true; return; }
    $("vfSel").innerHTML = cycles.map((c, i) => `<option value="${i}">#${c.registryId} · ${(c.recordedAt || "").slice(0, 10)} · ${c.verdict}</option>`).join("");
    choose(0); run();
  }).catch(() => { $("vfSel").innerHTML = "<option>Could not load the log</option>"; });
  // the laws, tested on mainnet: law-breaking rebalances that reverted on chain (data/laws.json, written by agents/src/lawproof.ts)
  fetch("data/laws.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d) => {
    const t = d && (d.tests || []).filter((x) => x.status === "reverted"); if (!t || !t.length) return;
    const esc = (x) => String(x ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    $("lawList").innerHTML = t.map((x) => `<li><div class="vf-law"><b>${esc(x.law)}</b><span>Tried to ${esc(x.attempted)}.</span></div><div class="vf-rev"><span class="vf-x">Reverted</span><code>${esc(x.revert)}</code><a href="${esc(d.explorer)}/tx/${esc(x.tx)}" target="_blank" rel="noopener">${esc(x.tx.slice(0, 10))}… · block ${x.block}</a></div></li>`).join("");
    $("laws").hidden = false;
  }).catch(() => {});
})();
