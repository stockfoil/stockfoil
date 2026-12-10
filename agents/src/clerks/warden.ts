// The Warden is code on purpose: limits are not a matter of a model's judgment.
// It asks the MCP server to run the same checks as IndexVault.rebalance(); the server re-runs them again on record_cycle.
import type { Vault } from "../mcp.js";

export interface WardenReview {
  verdict: "approve" | "trim" | "hold";
  checks: Record<string, { status: "pass" | "trim" | "fail"; detail: string; contractError?: string }>;
  final: { sells: Record<string, number>; buys: Record<string, number> };
  turnoverPct: number;
}

export async function warden(vault: Vault, proposal: { sells: Record<string, number>; buys: Record<string, number> }, ctx: { expectedSlippagePct: number; staleFeeds: string[] }) {
  const r = await vault.call<WardenReview>("review_proposal", { proposal, expectedSlippagePct: ctx.expectedSlippagePct, staleFeeds: ctx.staleFeeds });
  const notes = Object.values(r.checks).filter((c) => c.status !== "pass").map((c) => c.detail + (c.contractError ? ` (vault: ${c.contractError})` : ""));
  const empty = !Object.keys(proposal.sells).length && !Object.keys(proposal.buys).length;
  const text = empty ? "Nothing proposed; nothing to review."
    : r.verdict === "approve" ? "All five checks pass. Approved as proposed."
    : `${r.verdict === "trim" ? "Approved with changes." : "Hold."} ${notes.join(" ")}`;
  return { review: r, text };
}
