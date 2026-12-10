# The four clerks

One cycle = a fixed pipeline, orchestrated in code:

| Clerk | Role | How it works |
|---|---|---|
| Almanac | Macro | Claude (`claude-opus-5-5`, structured output) reads FRED series (CPI, core CPI, fed funds, 2y/10y, unemployment) and an optional operator context note. Returns a 0–1 risk score, a label, a sector bias and the facts it used |
| Measurer | Quant | Indicators are computed in code from daily closes (20-day momentum, 20/60-day vol, RSI 14, staleness, average correlation). Claude only classifies and explains them |
| Steward | Portfolio Manager | Claude proposes sells and buys from the holdings (read through MCP) and both reports. Proposals that don't balance or name unknown tickers get one correction round, then become "propose nothing" |
| Warden | Risk | Code, not a model: `review_proposal` on the MCP server runs the same checks as `IndexVault.rebalance()`. `record_cycle` runs them again server-side, so a clerk can't talk its way past a limit |

Nothing signs or sends a transaction. `--apply` only updates the simulated vault.

## Run

```
npm install
ant auth login                          # or export ANTHROPIC_API_KEY=...
export FRED_API_KEY=...                 # optional, free: fred.stlouisfed.org/docs/api/api_key.html
export MASSIVE_API_KEY=...              # optional, free tier: massive.com (formerly Polygon; without it: a labelled synthetic fixture)
npm run cycle -- --label "CPI day" --context "Core CPI 3.4% y/y vs 3.1% expected" --apply
npm test                                # 5 tests, no API calls (a fake model stands in for Claude)
```

The cycle starts the MCP server from `../mcp-server/dist` with state in `agents/.state/sim.json`. To see the same decisions from Claude Code, give the registered server the same state file:

```
claude mcp remove stockfoil -s user
claude mcp add -s user -e STOCKFOIL_STATE_FILE=$PWD/.state/sim.json stockfoil -- npx -y stockfoil-mcp
```

Expected fill vs. oracle is an assumed figure (`--slippage`, default 0.4%) until DEX quotes are wired in; the transcript says so.
