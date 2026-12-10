<p align="center"><img src="brand/stockfoil-kit/banner/x-banner-1500x500.png" alt="Stockfoil: four clerks propose, the stick decides"></p>

# Stockfoil Index

An index vault on Robinhood Chain. Four AI clerks (Almanac/Macro, Measurer/Quant, Steward/Portfolio Manager, Warden/Risk) propose rebalances; the contract decides what is allowed and notches every rebalance on chain.

[stockfoil.org](https://stockfoil.org) · [npm: stockfoil-mcp](https://www.npmjs.com/package/stockfoil-mcp) · X (coming soon)

> Prototype. The contracts are tested but **not audited**. Nothing here is an offer or investment advice; stock tokens on Robinhood Chain aren't available in every country.

```
contracts/    Foundry: IndexVault (ERC-4626), GuardrailController, DecisionRegistry, deploy script, tests
mcp-server/   MCP server, published as stockfoil-mcp (npx -y stockfoil-mcp)
agents/       the four clerks on the Claude API, with FRED and market data
frontend/     stockfoil.org: landing (index.html) and the counting house (app.html, with the clerks' live log)
brand/        logo, banner, bio
```

## Contracts

```
cd contracts
forge install foundry-rs/forge-std OpenZeppelin/openzeppelin-contracts@v5.1.0 --no-git   # libs are not vendored
forge test
```

What the Portfolio Manager key (the executor) can and cannot do:

- It can only call `rebalance()`: swaps between USDG and listed tokens, through allow-listed adapters.
- Every fill must be within `maxSlippageBps` (1%) of the Chainlink price. `minOut` comes from the oracle, not from the agent.
- After the trades, the vault checks the real portfolio:
  - NAV drop ≤ 1.5%
  - each stock ≤ its cap (15%, T-bills 25%), unless this rebalance lowered it
  - cash ≥ 2%
  - basket assets sold today ≤ 5% of NAV. Deploying cash into the basket is not counted.
- Prices are refused when they are stale, non-positive, or read while the L2 sequencer is down or inside its grace period.
- The guardian can pause. Only the owner unpauses.
- `redeemInKind()` needs no oracle and works while paused.
- The owner cannot raise a limit past the `HARD_*` ceilings.
- Neither the owner nor the executor has any function that moves funds out.

Trust assumptions:

- The owner (should be a multisig or timelock) chooses the listed feeds and adapters.
- The base stablecoin is valued at $1.
- Not audited.

Open questions to settle on testnet:

- Can a contract hold and transfer Robinhood stock tokens? There are reports of transfer restrictions.
- How are dividends and splits reflected in the token?
- Is there a tokenized T-bill on Robinhood Chain at all?

## MCP server

```
claude mcp add stockfoil -- npx -y stockfoil-mcp
cd mcp-server && npm install && npm test     # 17 tests; the chain tests deploy the contracts to a local anvil
```

## Agents

```
cd agents && npm install
# agents/.env (git-ignored): ANTHROPIC_API_KEY, and optionally FRED_API_KEY and MASSIVE_API_KEY
npm run cycle -- --label "CPI day" --apply --publish-to ../frontend/data/cycles.json
npm test                                     # no API calls; a fake model stands in for Claude
```

The Warden is code, not a model, and the MCP server re-runs its checks on every recorded cycle.

## Frontend

Static. Serve `frontend/` with any static server. The scenarios in the counting house are scripted and labelled "Simulation"; the "Live cycles" section shows the clerks' real log from `frontend/data/cycles.json`.
