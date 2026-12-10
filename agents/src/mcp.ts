// The clerks reach the vault only through the Stockfoil Index MCP server.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

export interface Vault {
  call<T = any>(tool: string, args?: Record<string, unknown>): Promise<T>;
  close(): Promise<void>;
}

export const DEFAULT_SERVER = fileURLToPath(new URL("../../mcp-server/dist/index.js", import.meta.url));

export async function connectVault(opts: { command?: string; args?: string[]; env?: Record<string, string> } = {}): Promise<Vault> {
  const transport = new StdioClientTransport({
    command: opts.command ?? "node",
    args: opts.args ?? [process.env.STOCKFOIL_MCP_SERVER ?? DEFAULT_SERVER],
    env: { ...(process.env as Record<string, string>), ...opts.env },
    stderr: "ignore",
  });
  const client = new Client({ name: "stockfoil-clerks", version: "0.1.0" });
  await client.connect(transport);
  return {
    async call(tool, args = {}) {
      const r = (await client.callTool({ name: tool, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
      const text = r.content.map((c) => c.text).join("\n");
      if (r.isError) throw new Error(`${tool}: ${text}`);
      return JSON.parse(text);
    },
    close: () => client.close(),
  };
}
