#!/usr/bin/env node
// npm run cycle -- --label "CPI day" --context "Core CPI 3.4% vs 3.1% expected" [--apply] [--new-day]
import { parseArgs } from "node:util";
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { ClaudeLlm, MODEL } from "./llm.js";
import { connectVault } from "./mcp.js";
import { runCycle } from "./pipeline.js";
import { writePublicLog } from "./publish.js";

const { values: a } = parseArgs({ options: {
  label: { type: "string", default: "scheduled cycle" },
  context: { type: "string" },
  apply: { type: "boolean", default: false },
  "new-day": { type: "boolean", default: false },
  slippage: { type: "string" },
  "publish-to": { type: "string" },
  "publish-only": { type: "boolean", default: false },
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
if (a["publish-only"]) {
  // npm run cycle -- --publish-only --publish-to ../frontend/data/cycles.json
  const n = writePublicLog(stateFile, a["publish-to"] ?? `${stateDir}/public-cycles.json`);
  console.log(`wrote ${n} cycles to ${a["publish-to"] ?? `${stateDir}/public-cycles.json`}`);
  process.exit(0);
}
const vault = await connectVault({ env: { STOCKFOIL_STATE_FILE: stateFile } });
const t0 = Date.now();
console.log(`Stockfoil Index cycle · ${MODEL} · ${a.apply ? "apply to simulation" : "dry run"}\n`);
try {
  const out = await runCycle(new ClaudeLlm(), vault, {
    label: a.label!, context: a.context, apply: a.apply, startNewDay: a["new-day"],
    expectedSlippagePct: a.slippage ? Number(a.slippage) : undefined,
    onStep: (who, text) => console.log(`■ ${who}\n  ${text}\n`),
  });
  const d = out.decision;
  console.log(`■ Verdict: ${d.verdict.toUpperCase()}${d.registryId != null ? ` · decision #${d.registryId}` : ""} · turnover ${d.turnoverPct}% · used today ${d.usedTurnoverTodayPct}%`);
  console.log(`  rationale hash ${d.rationaleHash}`);
  console.log(`  sources: macro ${out.sources.macro}; prices ${out.sources.prices}`);
  const tok = Object.entries(out.usage).map(([k, u]) => `${k} ${u.input}/${u.output}`).join(", ");
  console.log(`  tokens in/out: ${tok} · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (a["publish-to"]) console.log(`  published ${writePublicLog(stateFile, a["publish-to"])} cycles to ${a["publish-to"]}`);
} catch (e) {
  if (e instanceof Anthropic.AuthenticationError) console.error("No valid Anthropic credentials. Run `ant auth login` or set ANTHROPIC_API_KEY.");
  else if (e instanceof Anthropic.RateLimitError) console.error("Rate limited by the Claude API; try again shortly.");
  else if (e instanceof Anthropic.APIError) console.error(`Claude API error ${e.status}: ${e.message}`);
  else console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await vault.close();
}
