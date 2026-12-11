// Stockfoil studio server: the owner's /studio page, its API, and the public /api/token the site reads for its top bar.
// Listens on 127.0.0.1 only; nginx on stockfoil.org forwards /studio, /api/studio/ and /api/token here.
// Settings: STOCKFOIL_STUDIO_PORT (5944), STOCKFOIL_STUDIO_DATA (./data), STOCKFOIL_ALLOWED_ORIGIN (https://stockfoil.org),
// STUDIO_KEY and BURN_SECRET (else generated once into <data>/secrets.json), BURN_MAX_USD, BURN_DAY_USD, STOCKFOIL_TOKEN_RPC.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import * as S from "./studio.mjs";
import { vaultView, decisionView } from "./chain.mjs";

const PORT = Number(process.env.STOCKFOIL_STUDIO_PORT || 5944);
const ALLOWED = process.env.STOCKFOIL_ALLOWED_ORIGIN || "https://stockfoil.org";
const PAGE = new URL("./public/studio.html", import.meta.url);

// owner only, by the studio key; 10 wrong keys lock an address out for 10 minutes
const digest = (x) => createHash("sha256").update(String(x)).digest(), misses = new Map();
const ip = (req) => String(req.headers["x-real-ip"] || req.socket.remoteAddress || "");
function gate(req) {
  const who = ip(req), now = Date.now(), m = (misses.get(who) || []).filter((t) => now - t < 600_000);
  if (m.length >= 10) throw Object.assign(new Error("Too many wrong keys. Wait 10 minutes."), { status: 429 });
  if (!timingSafeEqual(digest(req.headers["x-studio-key"] || ""), digest(S.STUDIO_KEY))) {
    misses.set(who, [...m, now]); if (misses.size > 5000) misses.clear();
    throw Object.assign(new Error("Wrong studio key."), { status: 401 });
  }
}

const routes = [
  ["GET", "/api/token", () => S.publicView(), false],
  ["GET", "/api/studio/status", () => S.status(), true],
  ["POST", "/api/studio/token", (b) => S.saveToken(b), true],
  ["POST", "/api/studio/wallet", (b) => S.saveKey(b.privateKey || ""), true],
  ["DELETE", "/api/studio/wallet", () => S.removeKey(), true],
  ["POST", "/api/studio/buyback", (b) => S.buyback(b.usd), true],
  ["POST", "/api/studio/supply", (b) => S.burnSupply(b.usd), true],
  ["POST", "/api/studio/burn-held", () => S.burnHeld(), true],
];

const json = (res, status, v) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(v ?? null, (_, x) => (typeof x === "bigint" ? x.toString() : x)));

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x"), origin = req.headers.origin;
  if (origin && origin !== ALLOWED && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) { res.writeHead(403).end(); return; }
  if (url.pathname === "/studio" && req.method === "GET") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "x-robots-tag": "noindex", "x-frame-options": "DENY", "referrer-policy": "no-referrer" }).end(readFileSync(PAGE));
    return;
  }
  // public, read-only chain views
  if (req.method === "GET" && url.pathname === "/api/chain/vault") { try { json(res, 200, await vaultView()); } catch (e) { json(res, e.status || 502, { error: e.shortMessage || e.message }); } return; }
  const dm = req.method === "GET" && url.pathname.match(/^\/api\/chain\/decision\/(\d{1,6})$/);
  if (dm) { try { json(res, 200, await decisionView(Number(dm[1]))); } catch (e) { json(res, e.status || 502, { error: e.shortMessage || e.message }); } return; }
  const r = routes.find(([m, p]) => m === req.method && p === url.pathname);
  if (!r) { res.writeHead(404).end("not found"); return; }
  let body = {};
  if (req.method !== "GET") {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 4096) { json(res, 413, { error: "request too large" }); req.destroy(); return; } chunks.push(c); }
    try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}; } catch { body = {}; }
  }
  try { if (r[3]) gate(req); json(res, 200, await r[2](body)); }
  catch (e) { json(res, e.status || 400, { error: e.shortMessage || e.message }); }
}).listen(PORT, "127.0.0.1", () => console.log(`stockfoil studio on 127.0.0.1:${PORT}`));
