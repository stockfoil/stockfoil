// Scripted data for the agent desk. Nothing here is read from a chain or a market API.
// Limits mirror GuardrailController defaults in contracts/src/GuardrailController.sol.

const LIMITS = { capStock: 15, capBill: 25, turnover: 5, slippage: 0.5, minCash: 2, maxAgeH: 6 };

const HOLDINGS = [
  { sym: "NVDA", name: "NVIDIA", w: 13.5 },
  { sym: "MSFT", name: "Microsoft", w: 12.0 },
  { sym: "AAPL", name: "Apple", w: 11.5 },
  { sym: "AMZN", name: "Amazon", w: 8.0 },
  { sym: "GOOGL", name: "Alphabet", w: 7.5 },
  { sym: "META", name: "Meta", w: 6.0 },
  { sym: "AVGO", name: "Broadcom", w: 5.0 },
  { sym: "BRK.B", name: "Berkshire", w: 4.5 },
  { sym: "TSLA", name: "Tesla", w: 4.0 },
  { sym: "JPM", name: "JPMorgan", w: 3.5 },
  { sym: "BILL", name: "T-bill token", w: 20.0, bill: true },
  { sym: "USDG", name: "Cash", w: 4.5, cash: true },
];

const AGENTS = {
  macro: {
    name: "Almanac", alias: "Macro", role: "Reads rates, inflation, filings and news. Outputs a risk-on / risk-off score and a sector bias.",
    nodes: [
      { id: "fred", label: "FRED", sub: "CPI · rates", kind: "input", col: 0, row: 0 },
      { id: "fomc", label: "FOMC", sub: "calendar", kind: "input", col: 0, row: 1 },
      { id: "sec", label: "SEC EDGAR", sub: "8-K · 10-Q", kind: "input", col: 0, row: 2 },
      { id: "news", label: "Headlines", sub: "curated feeds", kind: "input", col: 0, row: 3 },
      { id: "norm", label: "Normalize", sub: "dedupe, date-check", kind: "step", col: 1, row: 1.5 },
      { id: "llm", label: "Macro read", sub: "model call", kind: "llm", col: 2, row: 1.5 },
      { id: "score", label: "Risk score", sub: "0 = on · 1 = off", kind: "step", col: 3, row: 1.5 },
      { id: "out", label: "To the Steward", sub: "score + bias", kind: "step", col: 4, row: 1.5 },
    ],
    edges: [["fred", "norm"], ["fomc", "norm"], ["sec", "norm"], ["news", "norm"], ["norm", "llm"], ["llm", "score"], ["score", "out"]],
  },
  quant: {
    name: "Measurer", alias: "Quant", role: "Reads oracle prices and pool depth. Outputs momentum and volatility signals and a trade route.",
    nodes: [
      { id: "px", label: "Chainlink", sub: "stock-token feeds", kind: "input", col: 0, row: 0 },
      { id: "seq", label: "Sequencer", sub: "no feed published", kind: "input", col: 0, row: 1 },
      { id: "depth", label: "Pool depth", sub: "DEX quotes", kind: "input", col: 0, row: 2.6 },
      { id: "fresh", label: "Freshness", sub: "age ≤ 6 h", kind: "check", col: 1, row: 0.5 },
      { id: "ind", label: "Indicators", sub: "RSI · ATR · vol", kind: "step", col: 2, row: 0 },
      { id: "corr", label: "Correlation", sub: "60-day matrix", kind: "step", col: 2, row: 1.2 },
      { id: "route", label: "Route", sub: "size vs depth", kind: "step", col: 2, row: 2.6 },
      { id: "sig", label: "Signals", sub: "momentum, vol", kind: "step", col: 3, row: 0.6 },
      { id: "out", label: "To the Steward", sub: "signals + route", kind: "step", col: 4, row: 1.5 },
    ],
    edges: [["px", "fresh"], ["seq", "fresh"], ["fresh", "ind"], ["fresh", "corr"], ["ind", "sig"], ["corr", "sig"], ["depth", "route"], ["sig", "out"], ["route", "out"]],
  },
  pm: {
    name: "Steward", alias: "Portfolio Manager", role: "Turns both reports into target weights, argues them out, and is the only key allowed to call rebalance().",
    nodes: [
      { id: "inM", label: "Almanac report", sub: "risk score + bias", kind: "input", col: 0, row: 0 },
      { id: "inQ", label: "Measurer report", sub: "signals + route", kind: "input", col: 0, row: 1 },
      { id: "hold", label: "Holdings", sub: "vault snapshot()", kind: "input", col: 0, row: 2 },
      { id: "opt", label: "Optimizer", sub: "target weights", kind: "step", col: 1, row: 1 },
      { id: "deb", label: "Debate", sub: "model call", kind: "llm", col: 2, row: 1 },
      { id: "risk", label: "Warden review", sub: "approve · trim · hold", kind: "check", col: 3, row: 1 },
      { id: "tx", label: "Build trades", sub: "minOut from oracle", kind: "step", col: 4, row: 1 },
      { id: "sign", label: "Sign", sub: "the Steward's capped key", kind: "chain", col: 5, row: 1 },
      { id: "reb", label: "rebalance()", sub: "IndexVault", kind: "chain", col: 6, row: 1 },
      { id: "reg", label: "record()", sub: "DecisionRegistry", kind: "chain", col: 7, row: 1 },
    ],
    edges: [["inM", "opt"], ["inQ", "opt"], ["hold", "opt"], ["opt", "deb"], ["deb", "risk"], ["risk", "tx"], ["tx", "sign"], ["sign", "reb"], ["reb", "reg"]],
  },
  risk: {
    name: "Warden", alias: "Risk", role: "Runs the contract's checks before anything is signed. It can trim or stop a proposal; it cannot loosen a limit.",
    nodes: [
      { id: "prop", label: "Proposal", sub: "from the Steward", kind: "input", col: 0, row: 1 },
      { id: "lim", label: "Limits", sub: "GuardrailController", kind: "input", col: 0, row: 3 },
      { id: "orc", label: "Oracles fresh", sub: "every listed feed", kind: "check", col: 1, row: 0 },
      { id: "cap", label: "Cap", sub: "≤ 15% per stock", kind: "check", col: 1, row: 1 },
      { id: "turn", label: "Turnover", sub: "≤ 5% sold per day", kind: "check", col: 1, row: 2 },
      { id: "slip", label: "Slippage", sub: "≤ 0.5% vs oracle", kind: "check", col: 1, row: 3 },
      { id: "cash", label: "Cash", sub: "≥ 2% after trades", kind: "check", col: 1, row: 4 },
      { id: "verdict", label: "Verdict", sub: "approve · trim · hold", kind: "step", col: 2, row: 2 },
      { id: "out", label: "To the Steward", sub: "final weights", kind: "step", col: 3, row: 2 },
    ],
    edges: [["prop", "orc"], ["prop", "cap"], ["prop", "turn"], ["lim", "slip"], ["lim", "cash"], ["prop", "slip"], ["prop", "cash"], ["lim", "turn"], ["orc", "verdict"], ["cap", "verdict"], ["turn", "verdict"], ["slip", "verdict"], ["cash", "verdict"], ["verdict", "out"]],
  },
};

// A proposal is a list of sells and buys in % of NAV. The Risk step in app.js trims it against LIMITS.
const SCENARIOS = [
  {
    id: "cpi", name: "Hot CPI print",
    blurb: "Core CPI comes in above forecast two weeks before an FOMC meeting.",
    macro: { score: 0.71, label: "risk-off", cpi: "core CPI 3.4% y/y vs 3.1% expected", fomc: "meeting in 13 days; futures now price no cut", sec: "no material filings in the basket", news: "rate-sensitive tech led the selloff", bias: "underweight high-multiple tech, overweight T-bills" },
    quant: { vol: "NVDA 20-day vol 52% (was 38%), TSLA 61%", rsi: "NVDA RSI 41, falling", corr: "basket correlation 0.78, highest in 60 days", depth: "NVDA pool absorbs $400k at 0.3% impact", slip: 0.4, signal: "momentum negative in NVDA, TSLA, META" },
    proposal: { sells: { NVDA: 2.5, TSLA: 1.5, META: 1.0, AVGO: 1.0 }, buys: { BILL: 4.5, USDG: 1.5 } },
    debate: {
      macroSays: "CPI beat by 0.3 points. Markets have stopped pricing a cut. Rate-sensitive, high-multiple names carry the most downside here.",
      quantSays: "Volatility agrees. NVDA's 20-day vol jumped from 38% to 52%, and the basket is moving as one block, so diversification is weaker than usual.",
      pmSays: "Proposal: sell 6.0% of NAV across NVDA, TSLA, META and AVGO; put 4.5% into T-bills and 1.5% into cash.",
    },
  },
  {
    id: "earn", name: "Strong chip earnings",
    blurb: "Two chipmakers in the basket beat revenue guidance; inflation data is unremarkable.",
    macro: { score: 0.36, label: "risk-on", cpi: "CPI in line at 2.9% y/y", fomc: "no meeting this month", sec: "NVDA and AVGO 8-Ks: revenue above guidance", news: "AI capex headlines dominate", bias: "overweight semiconductors" },
    quant: { vol: "vol steady; NVDA 20-day vol 36%", rsi: "NVDA RSI 64, AVGO 61", corr: "basket correlation 0.55", depth: "deep pools; $500k at 0.25% impact", slip: 0.3, signal: "momentum positive in NVDA, AVGO" },
    proposal: { sells: { BILL: 3.0 }, buys: { NVDA: 2.0, AVGO: 1.0 } },
    debate: {
      macroSays: "Nothing in the macro data argues for defense. The filings are the story: both chipmakers raised guidance.",
      quantSays: "Momentum confirms it without overheating. RSI is in the low 60s, and pools are deep enough to trade the size without moving price.",
      pmSays: "Proposal: sell 3.0% of NAV in T-bills; add 2.0% to NVDA and 1.0% to AVGO.",
    },
  },
  {
    id: "thin", name: "Thin weekend liquidity",
    blurb: "A rotation looks right on paper, but pools for two names are shallow over the weekend.",
    macro: { score: 0.52, label: "neutral", cpi: "no new data", fomc: "no meeting this month", sec: "META 10-Q: ad revenue slowing", news: "quiet weekend", bias: "slight tilt from META to MSFT" },
    quant: { vol: "vol normal", rsi: "META RSI 38", corr: "basket correlation 0.52", depth: "META pool: $120k moves price 1.8%", slip: 1.8, signal: "META weak, MSFT steady" },
    proposal: { sells: { META: 2.0 }, buys: { MSFT: 2.0 } },
    debate: {
      macroSays: "The META filing points to slower ad growth. A small move toward MSFT makes sense.",
      quantSays: "The view is fine but the market isn't there. Selling 2% of NAV in META costs about 1.8% in price impact right now.",
      pmSays: "Proposal: sell 2.0% of NAV in META and buy 2.0% of MSFT.",
    },
  },
  {
    id: "stale", name: "Paused feed (corporate action)",
    blurb: "TSLA's price feed is paused for a stock split; its last update is 26 hours old.",
    macro: { score: 0.48, label: "neutral", cpi: "no new data", fomc: "no meeting this month", sec: "TSLA 8-K: 3-for-1 split effective today", news: "split coverage", bias: "none" },
    quant: { vol: "vol normal", rsi: "—", corr: "basket correlation 0.50", depth: "pools normal", slip: 0.3, signal: "TSLA feed stale (26 h); no signal for it", stale: "TSLA" },
    proposal: { sells: { AAPL: 1.0 }, buys: { GOOGL: 1.0 } },
    debate: {
      macroSays: "No macro reason to move. Only the split is notable, and that changes the share count, not the value.",
      quantSays: "TSLA's feed hasn't updated in 26 hours while the split multiplier is applied. I have no usable price for it.",
      pmSays: "Proposal: a small 1.0% rotation from AAPL into GOOGL, which doesn't touch TSLA.",
    },
  },
];
