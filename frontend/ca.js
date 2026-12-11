/* The $FOIL contract address in the top bar, once the owner saves it in the studio (/studio). Until then the chip says "Coming soon". */
(() => {
  const chip = document.getElementById("caChip"); if (!chip) return;
  fetch("/api/token", { cache: "no-cache" }).then((r) => r.ok && r.json()).then((t) => {
    if (!t || !t.live || !/^0x[0-9a-fA-F]{40}$/.test(t.ca || "")) return;
    chip.classList.remove("soon");
    chip.querySelector(".ca-addr").textContent = t.ca.slice(0, 6) + "…" + t.ca.slice(-4);
    chip.title = (t.symbol ? "$" + t.symbol + " " : "") + t.ca;
    const buy = chip.querySelector(".ca-buy");
    if (t.buy && /^https:\/\//.test(t.buy)) { buy.href = t.buy; buy.hidden = false; }
    const btn = chip.querySelector(".ca-copy"); btn.hidden = false;
    btn.onclick = () => navigator.clipboard?.writeText(t.ca).then(() => {
      btn.classList.add("ok"); btn.setAttribute("aria-label", "Copied");
      setTimeout(() => { btn.classList.remove("ok"); btn.setAttribute("aria-label", "Copy the contract address"); }, 1600);
    });
  }).catch(() => {});
})();
