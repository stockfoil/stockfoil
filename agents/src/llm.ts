// One structured call to Claude. Each clerk asks for a JSON object that must match a Zod schema.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type * as z from "zod/v4";

export const MODEL = process.env.STOCKFOIL_MODEL ?? "claude-opus-5-5";

export interface Usage { input: number; output: number }
export interface Llm {
  ask<S extends z.ZodType>(req: { clerk: string; schema: S; system: string; user: string; effort?: "low" | "medium" | "high" }): Promise<{ data: z.infer<S>; usage: Usage }>;
}

export class ClaudeLlm implements Llm {
  constructor(private client = new Anthropic()) {}

  async ask<S extends z.ZodType>({ clerk, schema, system, user, effort = "medium" }: { clerk: string; schema: S; system: string; user: string; effort?: "low" | "medium" | "high" }) {
    const msg = await this.client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { effort, format: betaZodOutputFormat(schema) },
      // if a safety classifier declines, the server retries on a fallback model instead of failing the cycle
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system,
      messages: [{ role: "user", content: user }],
    });
    if (msg.stop_reason === "refusal") throw new Error(`${clerk}: the model declined (${JSON.stringify(msg.stop_details ?? null)})`);
    if (msg.stop_reason === "max_tokens") throw new Error(`${clerk}: output was cut off at max_tokens`);
    if (msg.parsed_output == null) throw new Error(`${clerk}: no structured output in the response`);
    return { data: msg.parsed_output as z.infer<S>, usage: { input: msg.usage.input_tokens, output: msg.usage.output_tokens } };
  }
}
