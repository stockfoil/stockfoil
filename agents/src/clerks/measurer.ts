import * as z from "zod/v4";
import type { Llm } from "../llm.js";
import type { indicators } from "../sources/prices.js";

export const QuantReport = z.object({
  signals: z.array(z.object({
    sym: z.string(),
    momentum: z.enum(["positive", "flat", "negative"]),
    volatility: z.enum(["calm", "normal", "elevated", "extreme"]),
  })),
  read: z.string().describe("Two or three sentences on momentum, volatility and how much the basket moves together"),
});
export type QuantReport = z.infer<typeof QuantReport>;

const SYSTEM = `You are the Measurer, the quant clerk of Stockfoil Index. You get indicators computed in code from daily closes: 20-day momentum, 20- and 60-day annualized volatility, RSI(14), staleness, and the basket's average 60-day correlation.
Classify each ticker's momentum and volatility from those numbers only, then write a short read. Mention any stale price explicitly: the vault cannot value the basket with a stale price.
If a ticker lists suspectPrints (a jump that snapped straight back the next day), say so and treat its volatility and momentum with caution: it may be a bad print in the feed, not a real move. Volatility here already leaves those days out.
If the data source says it is not market data, say so in the read.`;

export async function measurer(llm: Llm, input: { ind: ReturnType<typeof indicators> }) {
  const user = `Indicators (${input.ind.source}):\n${JSON.stringify(input.ind, null, 2)}`;
  return llm.ask({ clerk: "Measurer", schema: QuantReport, system: SYSTEM, user, effort: "low" });
}
