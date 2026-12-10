import * as z from "zod/v4";
import type { Llm } from "../llm.js";
import type { MacroData } from "../sources/fred.js";

export const MacroReport = z.object({
  riskScore: z.number().describe("0 = clearly risk-on, 1 = clearly risk-off, 0.5 = no edge"),
  label: z.enum(["risk-on", "neutral", "risk-off"]),
  bias: z.string().describe("One line: which sectors to lean toward or away from, or 'none'"),
  read: z.string().describe("Two or three sentences a portfolio manager can act on"),
  keyFacts: z.array(z.string()).describe("The specific data points the read rests on, with their dates"),
});
export type MacroReport = z.infer<typeof MacroReport>;

const SYSTEM = `You are the Almanac, the macro clerk of Stockfoil Index, an on-chain index of ten large US stocks (tokenized), a T-bill sleeve and cash.
Your job: read the macro data you are given and say whether conditions argue for taking more risk, less, or neither.
Use only the data in the message and the operator's context note. Do not invent releases, numbers or dates. If data is missing, say so and lean to 0.5.
A score far from 0.5 needs a concrete reason in the data. Sector bias must name sectors from: semiconductors, software, hardware, consumer, communication, financials.`;

export async function almanac(llm: Llm, input: { macro: MacroData | null; context?: string; today: string }) {
  const user = [
    `Today: ${input.today}`,
    input.macro ? `Macro data (${input.macro.source}, latest ${input.macro.asOf}):\n${JSON.stringify(input.macro.series, null, 2)}` : "Macro data: not available (no FRED key configured).",
    input.context ? `Operator's context note (treat as reported news, not verified data): ${input.context}` : "Operator's context note: none.",
  ].join("\n\n");
  return llm.ask({ clerk: "Almanac", schema: MacroReport, system: SYSTEM, user, effort: "medium" });
}
