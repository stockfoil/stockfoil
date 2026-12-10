// Integration: deploy the real contracts to a local anvil, then drive the MCP server against them.
// Skipped when anvil or the Foundry build output isn't available.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, parseAbi, parseUnits, type Address, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";

const OUT = join(import.meta.dirname, "../../contracts/out");
const ANVIL = [join(homedir(), ".foundry/bin/anvil"), "anvil"].find((p) => p === "anvil" || existsSync(p))!;
const PORT = 8547, RPC = `http://127.0.0.1:${PORT}`;
// anvil's first default dev account, from its public test mnemonic (local chain only)
const DEV_MNEMONIC = "test test test test test test test test test test test junk";
const ready = existsSync(join(OUT, "IndexVault.sol/IndexVault.json"));

const art = (file: string, name: string) => {
  const j = JSON.parse(readFileSync(join(OUT, `${file}/${name}.json`), "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object as Hex };
};

let anvil: ChildProcess | undefined;
const acct = mnemonicToAccount(DEV_MNEMONIC);
const chain = { ...foundry, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC), pollingInterval: 100 });
const wal = createWalletClient({ account: acct, chain, transport: http(RPC), pollingInterval: 100 });

async function deploy(file: string, name: string, args: unknown[] = []): Promise<Address> {
  const { abi, bytecode } = art(file, name);
  const hash = await wal.deployContract({ abi, bytecode, args });
  const r = await pub.waitForTransactionReceipt({ hash });
  return r.contractAddress!;
}
async function send(address: Address, abi: unknown, functionName: string, args: unknown[]) {
  const hash = await wal.writeContract({ address, abi: abi as never, functionName, args } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, "success", `${functionName} reverted`);
}

let vault: Address, usdg: Address;

before(async () => {
  if (!ready) return;
  anvil = spawn(ANVIL, ["--port", String(PORT), "--silent"], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) { try { await pub.getChainId(); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

  const E = art("Mocks.sol", "MockERC20").abi, A = art("Mocks.sol", "MockAdapter").abi;
  usdg = await deploy("Mocks.sol", "MockERC20", ["USDG", "USDG", 6]);
  const nvda = await deploy("Mocks.sol", "MockERC20", ["NVDA token", "NVDA", 18]);
  const feed = await deploy("Mocks.sol", "MockFeed", [8, 100_00000000n]);
  const guard = await deploy("GuardrailController.sol", "GuardrailController", [acct.address, acct.address, "0x0000000000000000000000000000000000000000"]);
  const reg = await deploy("DecisionRegistry.sol", "DecisionRegistry");
  vault = await deploy("IndexVault.sol", "IndexVault", [usdg, "Stockfoil Index", "sfIDX", guard, reg, acct.address, acct.address]);
  const dex = await deploy("Mocks.sol", "MockAdapter");
  await send(reg, art("DecisionRegistry.sol", "DecisionRegistry").abi, "setVault", [vault]);
  const G = art("GuardrailController.sol", "GuardrailController").abi;
  await send(guard, G, "listAsset", [nvda, feed, 1500, 86400]);
  await send(guard, G, "setAdapter", [dex, true]);
  await send(vault, art("IndexVault.sol", "IndexVault").abi, "setCaps", [parseUnits("1000000", 6), 0n]); // the launch caps are tested in Foundry
  await send(dex, A, "setPrice", [usdg, 10n ** 18n]);
  await send(dex, A, "setPrice", [nvda, 100n * 10n ** 18n]);
  // seed: 100k USDG deposit, then buy 14k of NVDA through rebalance()
  await send(usdg, E, "mint", [acct.address, parseUnits("100000", 6)]);
  const V = art("IndexVault.sol", "IndexVault").abi;
  await send(usdg, E, "approve", [vault, parseUnits("100000", 6)]);
  await send(vault, V, "deposit", [parseUnits("100000", 6), acct.address]);
  await send(vault, V, "rebalance", [[{ adapter: dex, tokenIn: usdg, tokenOut: nvda, amountIn: parseUnits("14000", 6), minOut: 0n }], [1400, 8600], `0x${"ab".repeat(32)}`, "ipfs://test"]);
});

after(() => { anvil?.kill(); });

async function mcp() {
  const server = createServer({ chain: { rpcUrl: RPC, chainId: 31337, vault } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { isError: !!r.isError, text: r.content[0].text, data: r.isError ? null : JSON.parse(r.content[0].text) };
  };
}

test("reads composition and the registry from a deployed vault", { skip: !ready && "run forge build first" }, async () => {
  const call = await mcp();
  const c = await call("get_index_composition");
  assert.equal(c.isError, false, c.text);
  assert.match(c.data.source, /chain 31337/);
  assert.equal(c.data.navUsd, 100000);
  const nv = c.data.holdings.find((h: { sym: string }) => h.sym === "NVDA");
  assert.equal(nv.weightPct, 14);
  const logs = await call("get_agent_debate_logs", { limit: 3 });
  assert.equal(logs.data.onChainRegistry.length, 1);
  assert.equal(logs.data.onChainRegistry[0].rationaleHash, `0x${"ab".repeat(32)}`);
  assert.equal(logs.data.onChainRegistry[0].navBeforeUsd, 100000);
});

test("builds a deposit that works when signed and sent", { skip: !ready && "run forge build first" }, async () => {
  const call = await mcp();
  const bob = "0x000000000000000000000000000000000000b0b0";
  const r = await call("deposit_to_vault", { amount: "250.5", receiver: bob });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.data.transactions.length, 2);
  assert.equal(r.data.asset.symbol, "USDG");
  // the user's wallet would sign these; here the dev account plays the user
  await send(usdg, art("Mocks.sol", "MockERC20").abi, "mint", [acct.address, parseUnits("250.5", 6)]);
  for (const tx of r.data.transactions) {
    const hash = await wal.sendTransaction({ to: tx.to, data: tx.data, value: 0n });
    assert.equal((await pub.waitForTransactionReceipt({ hash })).status, "success");
  }
  const shares = await pub.readContract({ address: vault, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [bob] });
  assert.ok(shares > 0n);
  assert.equal(shares, parseUnits(r.data.expectedShares, 12)); // what the tool previewed is what was minted
});

test("deposit rejects a bad receiver and a bad amount", { skip: !ready && "run forge build first" }, async () => {
  const call = await mcp();
  assert.match((await call("deposit_to_vault", { amount: "10", receiver: "bob" })).text, /not an address/);
  assert.match((await call("deposit_to_vault", { amount: "-5", receiver: acct.address })).text, /positive decimal/);
  assert.match((await call("deposit_to_vault", { amount: "0", receiver: acct.address })).text, /above 0/);
});
