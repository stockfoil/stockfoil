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

## Robinhood Chain status

- **Mainnet (4663), checked on a local fork, nothing broadcast:** `test/Fork.t.sol` runs the vault on real USDG, NVDA and SGOV tokens, real Chainlink feeds and real Uniswap v3 pools. `script/ConfigureMainnet.s.sol` lists NVDA, MSFT, AAPL, AMZN, GOOGL, META, TSLA and SGOV (the T-bill sleeve). Not listed: AVGO (no Chainlink feed), JPM (no feed, no live pool), BRK.B (not tokenized).
  `FORK_RPC=https://rpc.mainnet.chain.robinhood.com forge test --match-path test/Fork.t.sol`
- **No L2 sequencer uptime feed is published for Robinhood Chain**, so the controller runs with `SEQUENCER_FEED=0x0` and relies on the price-age limit.
- **Testnet (46630):** no official USDG and no Chainlink feeds, so the testnet deployment uses `DEMO=true` (labelled no-value tokens, real vault rules).
- **The clerks** quote every leg on Uniswap QuoterV2 (mainnet, read-only) against Chainlink; a leg with no pool or feed holds the cycle.
- Mainnet deployment is not done: it needs an external audit first.

## Testnet deployment (Robinhood Chain testnet, 46630)

Source verified on [the explorer](https://explorer.testnet.chain.robinhood.com). Demo mode: dUSDG, dNVDA, dMSFT and dBILL are labelled no-value tokens with mock feeds and a mock DEX; the vault, limits and registry are the real contracts.

| Contract | Address |
|---|---|
| IndexVault (sfIDX) | `0x069b8B43A50955A0C5b10e1258660399a70Cf063` |
| GuardrailController | `0xC9aeA6A817adBC2c1018D7e52C8322b9509c79a3` |
| DecisionRegistry | `0x91a59aA157BB1B8834D86339a679866bff4C687b` |
| dUSDG (base) | `0xB6baAb583BFC84276515B1F5f0EEF85C3cCB3FF2` |
| MockAdapter | `0xD7498eA35203F88e55e60D064f1024E818cE46cA` |

- First rebalance (3% dNVDA, 2% dBILL, rationale hash from a live clerks' cycle): `0xbc9259fc7727f9e94587b37cd97d6c791c18c8cd95b818afb73b126cfb8bac8e`. A 20% dNVDA order reverts on the 15% cap.
- The vault also received and holds 1 official testnet TSLA stock token, so a contract can hold stock tokens.
- Point the MCP server at it: `STOCKFOIL_RPC_URL=https://rpc.testnet.chain.robinhood.com STOCKFOIL_VAULT=0x069b8B43A50955A0C5b10e1258660399a70Cf063 STOCKFOIL_CHAIN_ID=46630 npx -y stockfoil-mcp`
