<p align="center"><img src="https://raw.githubusercontent.com/stockfoil/.github/main/profile/banner.jpg" alt="Stockfoil: four clerks propose, the stick decides"></p>

# stockfoil-mcp

MCP server for **[Stockfoil Index](https://stockfoil.org)**, an index vault on Robinhood Chain where four AI clerks propose rebalances and the contract decides. Plug it into Claude (or any MCP client) to read the basket, build a personal view of it, and watch the clerks' review run against the vault's limits.

**No tool can sign or send a transaction.** Deposits come back as unsigned transactions for your own wallet.

## Install

Claude Code:

```
claude mcp add stockfoil -- npx -y stockfoil-mcp
```

Claude Desktop (`claude_desktop_config.json`):

```json
{ "mcpServers": { "stockfoil": { "command": "npx", "args": ["-y", "stockfoil-mcp"] } } }
```

Then ask, for example: *"Show the Stockfoil basket"*, *"Build me a sub-index without TSLA, semiconductors +15%, max 12% per stock"*, *"Run a rebalance evaluation for a hot CPI print"*.

## Tools

| Tool | What it does |
|---|---|
| `get_index_composition` | Holdings, weights, USD value, NAV, today's turnover used |
| `simulate_custom_subindex` | Include or exclude stocks or sectors, tilt sectors, set a stricter cap or different T-bill/cash sleeves. A view, not a separate vault |
| `trigger_rebalance_evaluation` | One cycle of the four clerks on a scenario: transcript, each check with the contract error it maps to, final trades, rationale hash |
| `review_proposal` | Run the vault's checks on any proposed trades: approve, trim to fit, or hold |
| `record_cycle` | Store a cycle in the log. The server re-runs the review itself; a caller's verdict is never trusted |
| `get_agent_debate_logs` | Recent decisions with each clerk's messages; on-chain `DecisionRegistry` entries when a vault is configured |
| `deposit_to_vault` | Two unsigned transactions (approve, then ERC-4626 deposit) |

Resources: `stockfoil://nav`, `stockfoil://weights`, `stockfoil://macro-risk`, `stockfoil://limits`.

## The limits it checks

No stock above 15% of NAV (T-bills 25%) · at most 5% of NAV sold per UTC day · every fill within 0.5% of the Chainlink price · NAV drop at most 1.5% per rebalance · cash at least 2% · no stale price, and none while the L2 sequencer is down. These mirror `IndexVault.rebalance()`, which reverts on any breach.

## Data source

With no configuration everything is a **labelled simulation**: every answer says `source: simulation`. To read a deployed vault:

```
STOCKFOIL_RPC_URL=https://rpc.mainnet.chain.robinhood.com  STOCKFOIL_CHAIN_ID=4663  STOCKFOIL_VAULT=0x...
```

`STOCKFOIL_STATE_FILE=/path/sim.json` keeps the simulated vault and decision log between runs.

## Status

Prototype. The contracts are written and tested but **not deployed and not audited**. Nothing here is an offer or investment advice, and stock tokens on Robinhood Chain aren't available in every country.

[stockfoil.org](https://stockfoil.org) · [GitHub](https://github.com/stockfoil/stockfoil) · X (coming soon)
