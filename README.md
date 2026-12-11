<p align="center"><img src="brand/stockfoil-kit/banner/x-banner-1500x500.png" alt="Stockfoil: four clerks propose, the stick decides"></p>

# Stockfoil Index

An index vault on Robinhood Chain. Four AI clerks (Almanac/Macro, Measurer/Quant, Steward/Portfolio Manager, Warden/Risk) propose rebalances; the contract decides what is allowed and notches every rebalance on chain.

[stockfoil.org](https://stockfoil.org) · [npm: stockfoil-mcp](https://www.npmjs.com/package/stockfoil-mcp) · [X: @stockfoil](https://x.com/stockfoil)

> Prototype. The contracts are tested but **not audited**. Nothing here is an offer or investment advice; stock tokens on Robinhood Chain aren't available in every country.

```
contracts/    Foundry: IndexVault (ERC-4626), GuardrailController, DecisionRegistry, deploy script, tests
mcp-server/   MCP server, published as stockfoil-mcp (npx -y stockfoil-mcp)
agents/       the four clerks on the Claude API, with FRED and market data
frontend/     stockfoil.org: landing (index.html) and the counting house (app.html, served at /app; with the clerks' live log)
brand/        logo, banner, bio
```

## v1.5 (December 2026)

| Page | What it does |
|---|---|
| [stockfoil.org/verify](https://stockfoil.org/verify) | Match the halves: the browser re-hashes a cycle's published reasoning (SHA-256 of `{scenario, day, transcript}`) and compares it with the `rationaleHash` stored in DecisionRegistry. Editing one word breaks the match. |
| [stockfoil.org/build](https://stockfoil.org/build) | Build your index: weights under the vault's caps (stocks 15%, SPY/QQQ/SGOV 25%, cash at least 2%), run buy-and-hold over the daily closes in `data/candles.json` next to SPY. Hypothetical. |
| [stockfoil.org/vault](https://stockfoil.org/vault) | Deposit USDG and redeem sfIDX (as USDG or in kind) from the visitor's own wallet (EIP-1193 / EIP-6963). Calldata is encoded in the page; approvals are for the exact amount. |
| Landing | Daily candles with search and the Measurer's whole-basket read; the vault's latest on-chain rebalance; every $FOIL burn read from chain. |

`studio/` serves the read-only chain views the pages use (`/api/chain/vault`, `/api/chain/decision/:id`, `/api/token`) and the owner's studio. `agents/src/candles.ts` refreshes the candles daily.

## Contracts

```
cd contracts
forge install foundry-rs/forge-std OpenZeppelin/openzeppelin-contracts@v5.1.0 --no-git   # libs are not vendored
forge test
```

What the Portfolio Manager key (the executor) can and cannot do:

- It can only call `rebalance()`: swaps between USDG and listed tokens, through allow-listed adapters.
- Every fill must be within `maxSlippageBps` (0.5%) of the Chainlink price. `minOut` comes from the oracle, not from the agent.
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
- Mainnet: deployed, see below. `script/DeployMainnet.s.sol` hands ownership to a 48 h TimelockController.

### Running the clerks on the real vault

```
cd agents
export STOCKFOIL_RPC_URL=https://rpc.mainnet.chain.robinhood.com STOCKFOIL_CHAIN_ID=4663 STOCKFOIL_VAULT=0x6453477185A369732D9C9993f4D62c8bF48cddb8
npm run cycle -- --label "daily" --plan      # read and review the real holdings, size and quote every leg, simulate rebalance() from the executor
npm run cycle -- --label "daily" --execute   # same, then send it with the executor key
```

- The executor key is read from `~/.stockfoil-mainnet/executor.key` (or `STOCKFOIL_EXECUTOR_KEY_FILE`), outside the repo. It can only call `rebalance()`; it needs a little ETH for gas.
- Every leg is quoted on Uniswap QuoterV2; a leg worse than 0.5% against Chainlink (or with no pool) is dropped, the rest goes ahead. `minOut` is the quote minus 0.3%, and the vault separately enforces oracle minus 0.5%.
- Nothing is sent if the simulation reverts; the contract's error is printed instead. Tested end to end on a mainnet fork (`agents/test/execute.test.ts`).

## Mainnet deployment (Robinhood Chain, 4663)

Deployed with `script/DeployMainnet.s.sol`. Source verified on [Sourcify](https://sourcify.dev) (exact match).

| Contract | Address |
|---|---|
| IndexVault (sfIDX) | `0x6453477185A369732D9C9993f4D62c8bF48cddb8` |
| GuardrailController | `0x65cc7dd32Cd13075ABAbE6103A388d09b70389ae` |
| DecisionRegistry | `0xa7d1Ae16FEDDEE2f6a1Ba4d7f450dE259Fa5D243` |
| UniswapV3Adapter | `0x74D6EFbd6212004e9CaCC81127cCc196EEb3b586` |
| TimelockController (owner of all three, 48 h delay) | `0x873EfF5AE9cbba93eca22Bb5e75EF5F4B2f297cc` |

- Base asset: USDG `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`. Basket: NVDA, MSFT, AAPL, AMZN, GOOGL, META, TSLA, AMD, MU (15% cap each), SPY and QQQ (index funds, 25% each) and SGOV (T-bills, 25%), with their Chainlink feeds.
- Executor (the clerks' hot key, rebalance only): `0xDd8BF7F1830Af596b267Cf10Fd7C4721863BFD3E`. Guardian (pause, halt cash exits): the admin wallet.
- Launch caps 25,000 USDG total, 5,000 per address; 0.3% entry and exit fee kept by the vault.
- Read it from the MCP server: `STOCKFOIL_RPC_URL=https://rpc.mainnet.chain.robinhood.com STOCKFOIL_VAULT=0x6453477185A369732D9C9993f4D62c8bF48cddb8 STOCKFOIL_CHAIN_ID=4663 npx -y stockfoil-mcp`

### Retired: first mainnet vault

The first deployment (`0x3C17A8b56D506bFaC7b3F2AA5a34306FEc01A265`, 8 assets) never took a deposit and is no longer used.
It was replaced on 2026-12-11 by the vault above, deployed with 12 assets from the start instead of waiting 48 hours
for the timelock to list four more.

## Testnet deployment (Robinhood Chain testnet, 46630)

Source verified on [the explorer](https://explorer.testnet.chain.robinhood.com). Demo mode: dUSDG, dNVDA, dMSFT and dBILL are labelled no-value tokens with mock feeds and a mock DEX; the vault, limits and registry are the real contracts.

| Contract | Address |
|---|---|
| IndexVault (sfIDX) | `0xc41eedD453ef752fc7c3B1b84d228b51BB0DaEDa` |
| GuardrailController | `0x8f8931F7C71136c304518362DbB65125d2a5e7ac` |
| DecisionRegistry | `0xb3A1Db743165CB8915219d0C0245761A73427EB5` |
| dUSDG (base) | `0xBF10b92c8de1fc1a33D1201B0F5d22F8806F60a4` |
| MockAdapter | `0x10dD9CEEc1c105b3bBa4fAAe8C589Ef64cbe7308` |

- First rebalance (3% dNVDA, 2% dBILL, rationale hash from a live clerks' cycle): `0x4db98248584e20cf659d5eb9e4c84bb585c4b3e2ba566bc98003eefb760550fe`. A 20% dNVDA order reverts on the 15% cap.
- The vault also received and holds 1 official testnet TSLA stock token, so a contract can hold stock tokens.
- Point the MCP server at it: `STOCKFOIL_RPC_URL=https://rpc.testnet.chain.robinhood.com STOCKFOIL_VAULT=0xc41eedD453ef752fc7c3B1b84d228b51BB0DaEDa STOCKFOIL_CHAIN_ID=46630 npx -y stockfoil-mcp`

## Security review (internal, December 2026)

An independent internal review (not a third-party audit firm) attacked the contracts with proof tests, including on a mainnet fork. No direct theft path for a compromised executor was found. Every finding below is fixed and has a regression test in `contracts/test/AuditFixes.t.sol`.

| ID | Finding | Fix |
|---|---|---|
| H-1 | Deposits and cash withdrawals at stale (weekend) prices could be arbitraged risk-free | Cash in/out needs every held price fresh (6 h for stocks, 26 h for SGOV); 0.3% entry and exit fee kept by the vault; in-kind exit always open |
| H-2 | One key was owner, guardian and executor | Mainnet deploy hands all ownership to a 48 h timelock; the executor must be a separate key |
| M-1 | A three-day weekend froze every NAV path; ERC-4626 `max*` views reverted | Valuation age up to 5 days; `max*` return 0 instead of reverting |
| M-2 | One paused stock token blocked the in-kind exit | `redeemInKindSkipping` leaves chosen tokens behind |
| M-3 | A compromised executor could bleed NAV slowly or trade at stale prices | Slippage limit 0.5%; rolling 0.5%-per-week loss budget; trades need fresh prices |
| M-4 | Issuer oracle pause and corporate actions were ignored | Pricing refuses `oraclePaused()` and a UI-multiplier change within a day; guardian can halt cash exits |
| L-4, L-5 | Adapter ownership; base asset listed by mistake | Adapter uses Ownable2Step; the base is never counted twice |

Launch caps: 25,000 USDG in total and 5,000 per address, raised only through the timelock. A third-party audit is still recommended before raising them.
