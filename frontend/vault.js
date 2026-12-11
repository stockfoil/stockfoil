/* The vault page: live numbers from /api/chain/vault, and deposit / redeem through the visitor's own wallet (EIP-1193,
   wallets found through EIP-6963). Calldata is encoded here by hand; the wallet signs and sends. No key ever reaches us. */
(() => {
  const $ = (id) => document.getElementById(id);
  const CHAIN = "0x1237", VAULT = "0x6453477185A369732D9C9993f4D62c8bF48cddb8", USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
  const EXPLORER = "https://robinhoodchain.blockscout.com";
  const SEL = { approve: "095ea7b3", allowance: "dd62ed3e", balanceOf: "70a08231", deposit: "6e553f65", redeem: "ba087652", redeemInKind: "a4bfc6b6", previewDeposit: "ef8b30f7", previewRedeem: "4cdad506", maxDeposit: "402d267d", maxRedeem: "d905777e" };
  const word = (v) => (typeof v === "bigint" ? v.toString(16) : v.toLowerCase().replace(/^0x/, "")).padStart(64, "0");
  const data = (fn, ...args) => "0x" + SEL[fn] + args.map(word).join("");
  const units = (s, d) => { const m = String(s).trim().replace(",", ".").match(/^(\d*)(?:\.(\d*))?$/); if (!m || (!m[1] && !m[2])) return null; return BigInt((m[1] || "0") + (m[2] || "").padEnd(d, "0").slice(0, d)); };
  const show = (v, d, p = 2) => (Number(v) / 10 ** d).toLocaleString("en-US", { minimumFractionDigits: p, maximumFractionDigits: p });
  let wallet = null, me = null, V = null, mode = "in", st = {};

  // ---------- public numbers ----------
  async function loadVault() {
    try { V = await (await fetch("/api/chain/vault", { cache: "no-store" })).json(); } catch { return; }
    if (!V || V.error) return;
    $("vtNav").textContent = "$" + V.navUsd.toLocaleString("en-US", { maximumFractionDigits: 2 });
    $("vtNps").textContent = V.navPerShare ? V.navPerShare.toFixed(4) : "—";
    $("vtRoom").textContent = Math.max(0, V.caps.totalUsdg - V.totalAssetsUsdg).toLocaleString("en-US", { maximumFractionDigits: 0 }) + " USDG";
    $("vtFresh").textContent = V.paused ? "Paused" : V.pricesFresh ? "Fresh" : "Stale (cash exits wait)";
    $("vtHold").innerHTML = V.holdings.map((h) => `<span style="flex:${h.weightPct}" title="${h.sym} ${h.weightPct}%"><b>${h.sym}</b> ${h.weightPct.toFixed(0)}%</span>`).join("");
  }

  // ---------- wallets ----------
  const found = new Map();
  addEventListener("eip6963:announceProvider", (e) => { found.set(e.detail.info.uuid, e.detail); listWallets(); });
  dispatchEvent(new Event("eip6963:requestProvider"));
  function listWallets() {
    const opts = [...found.values()].map((w) => ({ name: w.info.name, icon: w.info.icon, p: w.provider }));
    if (!opts.length && window.ethereum) opts.push({ name: window.okxwallet ? "OKX Wallet" : "Browser wallet", p: window.okxwallet || window.ethereum });
    $("vtWallets").innerHTML = opts.length ? opts.map((o, i) => `<button type="button" class="pg-btn ghost" data-i="${i}">${o.icon ? `<img src="${o.icon}" alt="" width="20" height="20">` : ""}${o.name}</button>`).join("")
      : `<p class="vt-none">No wallet found in this browser. Install OKX Wallet or MetaMask, or open this page in your wallet's browser.</p>`;
    $("vtWallets").querySelectorAll("button").forEach((b) => b.onclick = () => connect(opts[Number(b.dataset.i)].p));
  }
  setTimeout(listWallets, 400);

  const rq = (method, params = []) => wallet.request({ method, params });
  const call = async (to, d) => BigInt(await rq("eth_call", [{ to, data: d }, "latest"]));
  async function onChain() {
    if ((await rq("eth_chainId")).toLowerCase() === CHAIN) return;
    try { await rq("wallet_switchEthereumChain", [{ chainId: CHAIN }]); }
    catch (e) { if (e.code !== 4902 && e?.data?.originalError?.code !== 4902) throw e;
      await rq("wallet_addEthereumChain", [{ chainId: CHAIN, chainName: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: ["https://rpc.mainnet.chain.robinhood.com"], blockExplorerUrls: [EXPLORER] }]); }
  }
  async function connect(p) {
    wallet = p; say("Connecting…");
    try {
      [me] = await rq("eth_requestAccounts"); await onChain();
      p.on?.("accountsChanged", (a) => { me = a[0] || null; me ? refresh() : off(); });
      p.on?.("chainChanged", () => refresh());
      $("vtWallet").hidden = true; $("vtMe").hidden = false; $("vtAddr").textContent = me.slice(0, 6) + "…" + me.slice(-4); say("");
      await refresh();
    } catch (e) { say(err(e), true); wallet = null; }
  }
  function off() { wallet = null; me = null; $("vtWallet").hidden = false; $("vtMe").hidden = true; setButtons(); }
  $("vtOff").onclick = off;

  async function refresh() {
    if (!wallet || !me) return setButtons();
    try {
      await onChain();
      const [usdg, sh, allow, maxIn, maxOut] = await Promise.all([call(USDG, data("balanceOf", me)), call(VAULT, data("balanceOf", me)), call(USDG, data("allowance", me, VAULT)), call(VAULT, data("maxDeposit", me)), call(VAULT, data("maxRedeem", me))]);
      st = { usdg, sh, allow, maxIn, maxOut };
      $("vtUsdg").textContent = show(usdg, 6); $("vtShares").textContent = show(sh, 12, 6);
      $("vtWorth").textContent = V && V.navPerShare ? "$" + (Number(sh) / 1e12 * V.navPerShare).toLocaleString("en-US", { maximumFractionDigits: 2 }) : "—";
    } catch (e) { say(err(e), true); }
    setButtons(); preview();
  }

  // ---------- forms ----------
  document.querySelectorAll(".vt-tabs button").forEach((b) => b.onclick = () => { mode = b.dataset.t; document.querySelectorAll(".vt-tabs button").forEach((x) => x.setAttribute("aria-selected", x === b)); $("vtIn").hidden = mode !== "in"; $("vtOut").hidden = mode !== "out"; say(""); setButtons(); preview(); });
  const how = () => document.querySelector('input[name="how"]:checked').value;
  document.querySelectorAll('input[name="how"]').forEach((r) => r.onchange = () => { setButtons(); preview(); });
  $("vtMaxIn").onclick = () => { if (!st.usdg) return; const m = st.usdg < st.maxIn ? st.usdg : st.maxIn; $("vtAmt").value = (Number(m) / 1e6).toFixed(6).replace(/\.?0+$/, ""); preview(); setButtons(); };
  $("vtMaxOut").onclick = () => { if (st.sh == null) return; $("vtSh").value = (Number(st.sh) / 1e12).toFixed(12).replace(/\.?0+$/, ""); preview(); setButtons(); };
  $("vtAmt").oninput = () => { preview(); setButtons(); }; $("vtSh").oninput = () => { preview(); setButtons(); };

  function setButtons() {
    const bi = $("vtGoIn"), bo = $("vtGoOut");
    if (!wallet || !me) { bi.disabled = bo.disabled = true; bi.textContent = bo.textContent = "Connect a wallet first"; return; }
    const a = units($("vtAmt").value, 6), s = units($("vtSh").value, 12);
    if (!a) { bi.disabled = true; bi.textContent = "Enter an amount"; }
    else if (a > (st.usdg ?? 0n)) { bi.disabled = true; bi.textContent = "More than your USDG"; }
    else if (a > (st.maxIn ?? 0n)) { bi.disabled = true; bi.textContent = st.maxIn === 0n ? "Deposits are closed right now" : `Above your room (${show(st.maxIn, 6)} USDG)`; }
    else { bi.disabled = false; bi.textContent = a > (st.allow ?? 0n) ? "Approve, then deposit" : "Deposit"; }
    if (!s) { bo.disabled = true; bo.textContent = "Enter an amount"; }
    else if (s > (st.sh ?? 0n)) { bo.disabled = true; bo.textContent = "More than your sfIDX"; }
    else if (how() === "cash" && s > (st.maxOut ?? 0n)) { bo.disabled = true; bo.textContent = "Cash exits wait for fresh prices: use in kind"; }
    else { bo.disabled = false; bo.textContent = how() === "cash" ? "Redeem for USDG" : "Redeem in kind"; }
  }
  let pv = 0;
  async function preview() {
    const id = ++pv;
    if (mode === "in") { const a = units($("vtAmt").value, 6); if (!a || !wallet) { $("vtPrevIn").textContent = "Entry fee 0.3%, kept in the vault for the other holders."; return; }
      try { const sh = await call(VAULT, data("previewDeposit", a)); if (id === pv) $("vtPrevIn").textContent = `You get about ${show(sh, 12, 6)} sfIDX. Fee ${show(a * 30n / 10000n, 6, 4)} USDG.`; } catch { $("vtPrevIn").textContent = "The vault can't take this amount right now."; } }
    else { const s = units($("vtSh").value, 12); if (!s || !wallet) { $("vtPrevOut").textContent = ""; return; }
      if (how() === "kind") { $("vtPrevOut").textContent = `You get your slice of each holding (${(V?.holdings || []).map((h) => h.sym).join(", ")}), no fee.`; return; }
      try { const u = await call(VAULT, data("previewRedeem", s)); if (id === pv) $("vtPrevOut").textContent = `You get about ${show(u, 6)} USDG after the 0.3% exit fee.`; } catch { $("vtPrevOut").textContent = "Cash exits are waiting for fresh prices. In kind is always open."; } }
  }

  // ---------- send ----------
  async function send(to, d, label) {
    say(`${label}: confirm in your wallet…`);
    const hash = await rq("eth_sendTransaction", [{ from: me, to, data: d }]);
    say(`${label}: sent, waiting for the block… <a href="${EXPLORER}/tx/${hash}" target="_blank" rel="noopener">view</a>`, false, true);
    for (let i = 0; i < 120; i++) { const r = await rq("eth_getTransactionReceipt", [hash]).catch(() => null); if (r) { if (r.status !== "0x1") throw new Error(`${label} failed on chain.`); return hash; } await new Promise((ok) => setTimeout(ok, 1500)); }
    throw new Error(`${label} is taking long. Check it on the explorer before trying again.`);
  }
  $("vtIn").onsubmit = async (e) => { e.preventDefault(); const a = units($("vtAmt").value, 6); if (!a) return; $("vtGoIn").disabled = true;
    try { await onChain(); if (a > st.allow) await send(USDG, data("approve", VAULT, a), "Approve " + show(a, 6) + " USDG");
      const h = await send(VAULT, data("deposit", a, me), "Deposit"); say(`Deposited ${show(a, 6)} USDG. <a href="${EXPLORER}/tx/${h}" target="_blank" rel="noopener">See the transaction</a>`, false, true); $("vtAmt").value = "";
    } catch (x) { say(err(x), true); } await loadVault(); await refresh(); };
  $("vtOut").onsubmit = async (e) => { e.preventDefault(); const s = units($("vtSh").value, 12); if (!s) return; $("vtGoOut").disabled = true;
    try { await onChain(); const kind = how() === "kind";
      const h = await send(VAULT, data(kind ? "redeemInKind" : "redeem", s, me, me), kind ? "Redeem in kind" : "Redeem");
      say(`Redeemed ${show(s, 12, 6)} sfIDX${kind ? " in kind" : ""}. <a href="${EXPLORER}/tx/${h}" target="_blank" rel="noopener">See the transaction</a>`, false, true); $("vtSh").value = "";
    } catch (x) { say(err(x), true); } await loadVault(); await refresh(); };

  function err(e) { if (e?.code === 4001 || /reject|denied/i.test(e?.message || "")) return "You cancelled in your wallet. Nothing was sent."; return (e?.data?.message || e?.message || "Something went wrong.").slice(0, 220); }
  function say(t, bad, html) { const m = $("vtMsg"); m.className = "vt-msg" + (bad ? " bad" : ""); if (html) m.innerHTML = t; else m.textContent = t; }
  loadVault(); setButtons();
})();
