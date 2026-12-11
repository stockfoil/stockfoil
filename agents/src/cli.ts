#!/usr/bin/env node
// npm run cycle -- --label "CPI day" --context "Core CPI 3.4% vs 3.1% expected" [--apply] [--new-day]
// On a real vault (STOCKFOIL_RPC_URL, STOCKFOIL_VAULT, STOCKFOIL_CHAIN_ID set) the clerks read and review the real
// holdings; add --plan to size, quote and simulate the rebalance from the executor, --execute to also send it.
import { parseArgs } from "node:util";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { ClaudeLlm, MODEL } from "./llm.js";
import { connectVault } from "./mcp.js";
import { runAlmanac, runCycle } from "./pipeline.js";
import { writeAlmanac, writePublicLog, type ExecRecord } from "./publish.js";
import { dirname, join } from "node:path";
import { execConfigFromEnv, executeRebalance, loadExecutor, planRebalance, vaultSummary } from "./execute.js";

const { values: a } = parseArgs({ options: {
  label: { type: "string", default: "scheduled cycle" },
  context: { type: "string" },
  apply: { type: "boolean", default: false },
  "new-day": { type: "boolean", default: false },
  slippage: { type: "string" },
  "publish-to": { type: "string" },
  "publish-only": { type: "boolean", default: false },
  plan: { type: "boolean", default: false },
  "almanac-only": { type: "boolean", default: false },
  execute: { type: "boolean", default: false },
} });

// keys live in agents/.env (git-ignored); variables already set in the shell win
try { for (const line of readFileSync(fileURLToPath(new URL("../.env", import.meta.url)), "utf8").split("\n")) { const m = line.match(/^\s*([A-Z_]+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim(); } } catch {}

// catch keys copied literally from the README's placeholder lines
for (const k of ["ANTHROPIC_API_KEY", "FRED_API_KEY", "MASSIVE_API_KEY", "POLYGON_API_KEY"]) {
  if (/^\.+$|^<.*>$|^your/i.test(process.env[k] ?? "x")) {
    console.error(`${k} is set to a placeholder ("${process.env[k]}"). Put the real key in, or run \`unset ${k}\`${k === "ANTHROPIC_API_KEY" ? " and use `ant auth login`" : " to run without it"}.`);
    process.exit(1);
  }
}

const stateDir = fileURLToPath(new URL("../.state", import.meta.url));
mkdirSync(stateDir, { recursive: true });
const stateFile = process.env.STOCKFOIL_STATE_FILE ?? `${stateDir}/sim.json`;
const exec = execConfigFromEnv();
const execFile = `${stateFile}.exec.json`; // what happened on chain for each logged cycle
const execs: Record<number, ExecRecord> = existsSync(execFile) ? JSON.parse(readFileSync(execFile, "utf8")) : {};
const explorer = process.env.STOCKFOIL_EXPLORER ?? "https://robinhoodchain.blockscout.com";
const publish = async (to: string) => exec
  ? writePublicLog(stateFile, to, { source: `Stockfoil clerks on the Claude API, reviewing the real vault ${exec.vault} on Robinhood Chain (chain ${exec.chainId})`, vault: await vaultSummary(exec), execs, explorer })
  : writePublicLog(stateFile, to);
if (a["publish-only"]) {
  // npm run cycle -- --publish-only --publish-to ../frontend/data/cycles.json
  const n = await publish(a["publish-to"] ?? `${stateDir}/public-cycles.json`);
  console.log(`wrote ${n} cycles to ${a["publish-to"] ?? `${stateDir}/public-cycles.json`}`);
  process.exit(0);
}
if ((a.plan || a.execute) && !exec) { console.error("--plan/--execute need STOCKFOIL_RPC_URL and STOCKFOIL_VAULT (and STOCKFOIL_CHAIN_ID)."); process.exit(1); }
if (exec && a.apply) { console.error("--apply is for the simulation; on a real vault use --plan, then --execute."); process.exit(1); }
if (a["almanac-only"]) {
  // npm run cycle -- --almanac-only --publish-to ../frontend/data/cycles.json   (writes almanac.json beside it)
  const r = await runAlmanac(new ClaudeLlm(), { context: a.context });
  for (const n of r.notes) console.log("note:", n);
  const out = writeAlmanac(join(dirname(a["publish-to"] ?? `${stateDir}/x.json`), "almanac.json"), r, MODEL);
  console.log(`Almanac: ${out.lean} (risk ${out.riskScore}) · ${out.news.length} items · ${out.macro ? out.macro.series.length : 0} FRED series`);
  process.exit(0);
}
const vault = await connectVault({ env: { STOCKFOIL_STATE_FILE: stateFile } });
const t0 = Date.now();
console.log(`Stockfoil Index cycle · ${MODEL} · ${exec ? `vault ${exec.vault} on chain ${exec.chainId}${a.execute ? " · EXECUTE" : a.plan ? " · plan + simulate" : " · review only"}` : a.apply ? "apply to simulation" : "dry run"}\n`);
try {
  const out = await runCycle(new ClaudeLlm(), vault, {
    label: a.label!, context: a.context, apply: a.apply, startNewDay: a["new-day"] && !exec, // on chain, days follow the chain's clock
    expectedSlippagePct: a.slippage ? Number(a.slippage) : undefined,
    onStep: (who, text) => console.log(`■ ${who}\n  ${text}\n`),
  });
  const d = out.decision;
  console.log(`■ Verdict: ${d.verdict.toUpperCase()}${d.registryId != null ? ` · decision #${d.registryId}` : ""} · turnover ${d.turnoverPct}% · used today ${d.usedTurnoverTodayPct}%`);
  console.log(`  rationale hash ${d.rationaleHash}`);
  console.log(`  sources: macro ${out.sources.macro}; prices ${out.sources.prices}`);
  const tok = Object.entries(out.usage).map(([k, u]) => `${k} ${u.input}/${u.output}`).join(", ");
  console.log(`  tokens in/out: ${tok} · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (exec && (a.plan || a.execute)) {
    const final = d.finalTrades as { sells: Record<string, number>; buys: Record<string, number> };
    if (d.verdict === "hold" || !Object.keys({ ...final.sells, ...final.buys }).filter((k) => k !== "USDG").length) {
      console.log("\n■ On chain: nothing to do (held or no trades).");
    } else {
      const plan = await planRebalance(exec, final);
      console.log(`\n■ On chain plan · NAV ${plan.navUsd.toLocaleString("en-US")} USD`);
      for (const l of plan.legs) console.log(`  ${l.side} ${l.sym} ${l.usd.toFixed(2)} USD: in ${l.amountIn}, quoted out ${l.quotedOut}, minOut ${l.minOut} (pool fee ${l.fee / 10_000}%)`);
      if (plan.skipped.length) console.log(`  skipped: ${plan.skipped.join("; ")}`);
      console.log(`  targets (bps): ${plan.targets.join(", ")}`);
      const account = loadExecutor();
      const r = await executeRebalance(exec, plan, d.rationaleHash, { account, send: a.execute });
      execs[d.logId] = { mode: a.execute ? "execute" : "plan", sent: r.sent, txHash: r.txHash, decisionId: r.decisionId, error: r.error, at: new Date().toISOString(), navBeforeUsd: r.navBeforeUsd, navAfterUsd: r.navAfterUsd };
      writeFileSync(execFile, JSON.stringify(execs, null, 2));
      if (r.error) { console.log(`  not sent: ${r.error}`); process.exitCode = 1; }
      else if (!r.sent) console.log(`  simulation passed (gas ~${r.gasEstimate}). Run again with --execute to send.`);
      else console.log(`  SENT ${r.txHash} · decision #${r.decisionId} · NAV ${r.navBeforeUsd} -> ${r.navAfterUsd}`);
    }
  }
  if (a["publish-to"]) {
    console.log(`  published ${await publish(a["publish-to"])} cycles to ${a["publish-to"]}`);
    const al = writeAlmanac(join(dirname(a["publish-to"]), "almanac.json"), out.almanac, MODEL);
    console.log(`  almanac: ${al.lean} · ${al.news.length} items`);
  }
} catch (e) {
  if (e instanceof Anthropic.AuthenticationError) console.error("No valid Anthropic credentials. Run `ant auth login` or set ANTHROPIC_API_KEY.");
  else if (e instanceof Anthropic.RateLimitError) console.error("Rate limited by the Claude API; try again shortly.");
  else if (e instanceof Anthropic.APIError) console.error(`Claude API error ${e.status}: ${e.message}`);
  else console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await vault.close();
}
