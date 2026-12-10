// MCP server: tools and resources for Stockfoil Index.
// Reads come from the chain when STOCKFOIL_RPC_URL + STOCKFOIL_VAULT are set, otherwise from the simulation.
// No tool signs or sends a transaction.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ASSETS, HARD_CEILINGS, LIMITS, SCENARIOS, SECTORS } from "./data.js";
import { review } from "./guardrails.js";
import { SimVault } from "./sim.js";
import { buildSubIndex, SpecError } from "./subindex.js";
import { buildDeposit, chainConfigFromEnv, chainHoldings, readComposition, readDecisions, type ChainConfig } from "./chain.js";

const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const fail = (message: string) => ({ isError: true, content: [{ type: "text" as const, text: message }] });

export function createServer(opts: { chain?: ChainConfig | null; sim?: SimVault } = {}) {
  const chain = opts.chain === undefined ? chainConfigFromEnv() : opts.chain;
  const sim = opts.sim ?? new SimVault(process.env.STOCKFOIL_STATE_FILE);
  const source = chain ? `chain ${chain.chainId}, vault ${chain.vault}` : "simulation (no vault configured; numbers are scripted)";
  const server = new McpServer({ name: "stockfoil", version: "0.1.1" }, {
    instructions: "Stockfoil Index is an index vault on Robinhood Chain run by four agents (Almanac/Macro, Measurer/Quant, Steward/Portfolio Manager, Warden/Risk). Every result says its source; 'simulation' means scripted numbers, not chain data. No tool can sign or send a transaction: deposit_to_vault returns unsigned transactions for the user's own wallet.",
  });

  async function composition() {
    if (chain) return { source, ...(await readComposition(chain)) };
    return { source, navUsd: sim.navUsd, navPerShareUsd: Math.round((sim.navUsd / sim.supply) * 10_000) / 10_000, supply: sim.supply, day: sim.day, usedTurnoverPct: sim.usedTurnoverPct, holdings: sim.composition() };
  }

  // ---------------------------------------------------------------- tools
  server.registerTool("get_index_composition", {
    title: "Get index composition",
    description: "Current holdings of the vault with weight and USD value per asset, NAV, and how much of today's 5% turnover budget is used.",
    annotations: { readOnlyHint: true, openWorldHint: !!chain },
  }, async () => {
    try { return json(await composition()); } catch (e) { return fail(`Could not read the vault: ${(e as Error).message}`); }
  });

  server.registerTool("simulate_custom_subindex", {
    title: "Simulate a custom sub-index",
    description: `Compute a personal view of the basket: include or exclude stocks or sectors, tilt sectors, set a stricter per-stock cap or different T-bill/cash sleeves. Returns weights, sector exposure and active share versus the base index. Read-only: it does not create a vault or move funds. Sectors: ${SECTORS.join(", ")}.`,
    inputSchema: {
      include: z.array(z.string()).optional().describe("Only these stock tickers, e.g. [\"NVDA\",\"MSFT\"]"),
      exclude: z.array(z.string()).optional().describe("Drop these stock tickers"),
      excludeSectors: z.array(z.string()).optional().describe("Drop whole sectors"),
      sectorTiltsPct: z.record(z.string(), z.number()).optional().describe("Relative tilt per sector in percent, e.g. {\"semiconductors\": 15} for +15%"),
      maxStockWeightPct: z.number().positive().optional().describe(`Per-stock cap, at most ${LIMITS.capStockPct}`),
      billPct: z.number().min(0).optional().describe(`T-bill sleeve, 0 to ${LIMITS.capBillPct}`),
      cashPct: z.number().optional().describe(`Cash sleeve, at least ${LIMITS.minCashPct}`),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (spec) => {
    try {
      const base = chain ? null : sim.holdings;
      if (!base) return fail("Sub-index simulation uses the simulated basket for now; chain-backed weights by sector need token metadata that isn't deployed yet.");
      return json({ source, ...buildSubIndex(base, spec) });
    } catch (e) {
      if (e instanceof SpecError) return fail(e.message);
      throw e;
    }
  });

  server.registerTool("trigger_rebalance_evaluation", {
    title: "Run a rebalance evaluation",
    description: `Run one cycle of the four clerks on a market scenario: Almanac and Measurer report, the Steward proposes, the Warden approves, trims or holds against the vault's limits. Returns the transcript, each check, the final trades and the rationale hash. The clerks are scripted in this version. With apply=true the simulated vault is updated and today's turnover budget is spent; nothing is ever sent on chain. Scenarios: ${SCENARIOS.map((s) => `${s.id} (${s.blurb})`).join("; ")}.`,
    inputSchema: {
      scenario: z.enum(SCENARIOS.map((s) => s.id) as [string, ...string[]]).describe("Which market scenario to evaluate"),
      apply: z.boolean().default(false).describe("Update the simulated vault if the Warden lets the trade through"),
      startNewDay: z.boolean().default(false).describe("Advance the simulated day first, which resets the daily turnover budget"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ scenario, apply, startNewDay }) => {
    if (startNewDay) sim.newDay();
    const d = sim.runCycle(scenario, apply);
    return json({ source: "simulation (scripted clerks)", ...d, review: undefined, checks: d.review.checks, finalTrades: d.review.final, usedTurnoverTodayPct: sim.usedTurnoverPct });
  });

  server.registerTool("get_agent_debate_logs", {
    title: "Get agent debate logs",
    description: "The most recent decisions with each clerk's messages, the verdict and the rationale hash. Held proposals are included; only sent rebalances get a registry id. When a vault is configured, on-chain DecisionRegistry entries are returned too.",
    inputSchema: { limit: z.number().int().min(1).max(50).default(5) },
    annotations: { readOnlyHint: true, openWorldHint: !!chain },
  }, async ({ limit }) => {
    const local = sim.decisions.slice(-limit).reverse().map(({ review, ...d }) => ({ ...d, checks: review.checks }));
    let onChain: unknown = "no vault configured";
    if (chain) { try { onChain = await readDecisions(chain, limit); } catch (e) { onChain = `could not read registry: ${(e as Error).message}`; } }
    return json({ simulatedLog: local, onChainRegistry: onChain });
  });

  server.registerTool("deposit_to_vault", {
    title: "Build a deposit",
    description: "Build the two unsigned transactions for a deposit (approve the stablecoin, then ERC-4626 deposit) for the user to review and sign in their own wallet. This server never holds keys and never sends anything.",
    inputSchema: {
      amount: z.string().describe("Amount of the vault's stablecoin as a decimal string, e.g. \"250.5\""),
      receiver: z.string().describe("Address that will receive the vault shares"),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async ({ amount, receiver }) => {
    if (!chain) return fail("No vault is deployed yet (STOCKFOIL_VAULT is not set), so there is nothing to deposit into. Stockfoil Index is a prototype; its contracts are not audited.");
    try { return json({ source, ...(await buildDeposit(chain, amount, receiver)), note: "Unsigned. Check the addresses and amount, then sign in your own wallet." }); }
    catch (e) { return fail((e as Error).message); }
  });

  // ---------------------------------------------------------------- for the agents
  const proposalShape = z.object({
    sells: z.record(z.string(), z.number().nonnegative()).describe("% of NAV to sell per ticker"),
    buys: z.record(z.string(), z.number().nonnegative()).describe("% of NAV to buy per ticker (USDG = cash)"),
  });
  const known = new Set(ASSETS.map((a) => a.sym));
  const badTicker = (p: { sells: Record<string, number>; buys: Record<string, number> }) => [...Object.keys(p.sells), ...Object.keys(p.buys)].find((s) => !known.has(s));

  server.registerTool("review_proposal", {
    title: "Review a proposal (the Warden)",
    description: "Run the vault's checks on a proposed set of trades against the current holdings: stale price, slippage, concentration caps, cash floor, daily turnover. Returns approve / trim / hold, each check with the contract error it maps to, and the trimmed trades. Read-only.",
    inputSchema: { proposal: proposalShape, expectedSlippagePct: z.number().nonnegative(), staleFeeds: z.array(z.string()).default([]) },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ proposal, expectedSlippagePct, staleFeeds }) => {
    const bad = badTicker(proposal);
    if (bad) return fail(`Unknown ticker ${bad}. Basket: ${[...known].join(", ")}`);
    try {
      if (chain) {
        const oc = await chainHoldings(chain);
        return json({ source, usedTurnoverTodayPct: oc.usedTurnoverPct, ...review(oc.holdings, proposal, { usedTurnoverPct: oc.usedTurnoverPct, expectedSlippagePct, staleFeed: staleFeeds[0] }) });
      }
      return json({ source: "simulation", usedTurnoverTodayPct: sim.usedTurnoverPct, ...review(sim.holdings, proposal, { usedTurnoverPct: sim.usedTurnoverPct, expectedSlippagePct, staleFeed: staleFeeds[0] }) });
    } catch (e) { return fail((e as Error).message); }
  });

  server.registerTool("advance_day", {
    title: "Start a new simulated day",
    description: "Advance the simulated vault to the next UTC day, which resets the 5% daily turnover budget. Simulation only.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async () => {
    if (chain) return fail("A vault is configured: days follow the chain's clock, not this server.");
    sim.newDay();
    return json({ source: "simulation", day: sim.day, usedTurnoverPct: sim.usedTurnoverPct });
  });

  server.registerTool("record_cycle", {
    title: "Record a clerks' cycle",
    description: "Store one cycle (transcript + proposal) in the decision log. The server re-runs the Warden's review itself; the caller's verdict is never trusted. With apply=true and a non-hold verdict the simulated vault is updated. Never sends anything on chain.",
    inputSchema: {
      scenario: z.string().describe("Short name for what prompted the cycle"),
      transcript: z.array(z.object({ clerk: z.string(), role: z.string(), text: z.string() })).min(1),
      proposal: proposalShape,
      expectedSlippagePct: z.number().nonnegative(),
      staleFeeds: z.array(z.string()).default([]),
      macro: z.object({ score: z.number().min(0).max(1), label: z.string() }).optional(),
      apply: z.boolean().default(false),
      startNewDay: z.boolean().default(false),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (a) => {
    if (chain && a.apply) return fail("A vault is configured: applying would mean signing a real rebalance, which this server never does. Record with apply=false.");
    const bad = badTicker(a.proposal);
    if (bad) return fail(`Unknown ticker ${bad}.`);
    if (a.startNewDay && !chain) sim.newDay();
    try {
      const onChain = chain ? await chainHoldings(chain) : undefined;
      const d = sim.commit({ scenario: a.scenario, transcript: a.transcript, proposal: a.proposal, expectedSlippagePct: a.expectedSlippagePct, staleFeed: a.staleFeeds[0], macro: a.macro, apply: a.apply, onChain });
      return json({ source: chain ? source : "simulation", ...d, review: undefined, checks: d.review.checks, finalTrades: d.review.final, usedTurnoverTodayPct: onChain ? onChain.usedTurnoverPct : sim.usedTurnoverPct });
    } catch (e) { return fail((e as Error).message); }
  });

  // ---------------------------------------------------------------- resources
  server.registerResource("nav", "stockfoil://nav", { title: "NAV", description: "Vault NAV and NAV per share", mimeType: "application/json" }, async (uri) => {
    const c = await composition();
    return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify({ source: c.source, navUsd: c.navUsd, supply: c.supply, navPerShareUsd: c.navUsd / Math.max(1, c.supply) }, null, 2) }] };
  });
  server.registerResource("weights", "stockfoil://weights", { title: "Weights", description: "Current asset weights", mimeType: "application/json" }, async (uri) => {
    const c = await composition();
    return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify({ source: c.source, weights: c.holdings.map((h) => ({ sym: h.sym, weightPct: h.weightPct })) }, null, 2) }] };
  });
  server.registerResource("macro-risk", "stockfoil://macro-risk", { title: "Macro risk", description: "The Almanac's latest risk score (0 = risk-on, 1 = risk-off)", mimeType: "application/json" }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify({ source: "simulation (scripted clerks)", ...sim.macro }, null, 2) }],
  }));
  server.registerResource("limits", "stockfoil://limits", { title: "Limits", description: "The vault's limits and the hard ceilings the owner can't exceed", mimeType: "application/json" }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify({ limits: LIMITS, hardCeilings: HARD_CEILINGS }, null, 2) }],
  }));

  return server;
}
