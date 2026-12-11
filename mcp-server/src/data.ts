// Base basket, limits and scenarios. Limits mirror the defaults in contracts/src/GuardrailController.sol.

export type Kind = "stock" | "fund" | "bill" | "cash"; // fund = an index ETF token (SPY, QQQ)
export interface Asset { sym: string; name: string; kind: Kind; sector: string }
export interface Holding extends Asset { w: number } // weight in % of NAV

export const LIMITS = {
  capStockPct: 15,
  capBillPct: 25,
  capFundPct: 25,
  dailyTurnoverPct: 5,
  slippagePct: 0.5,
  valueLossPct: 1.5,
  minCashPct: 2,
  maxPriceAgeH: 24,
  weeklyLossPct: 0.5,
  entryFeePct: 0.3,
  exitFeePct: 0.3,
  depositCapUsd: 25_000,
  accountCapUsd: 5_000,
} as const;

export const HARD_CEILINGS = {
  maxWeightPct: 25,
  dailyTurnoverPct: 20,
  slippagePct: 3,
  valueLossPct: 5,
  maxPriceAgeH: 120,
  weeklyLossPct: 10,
  feePct: 1,
} as const;

export const ASSETS: Asset[] = [
  { sym: "NVDA", name: "NVIDIA", kind: "stock", sector: "semiconductors" },
  { sym: "MSFT", name: "Microsoft", kind: "stock", sector: "software" },
  { sym: "AAPL", name: "Apple", kind: "stock", sector: "hardware" },
  { sym: "AMZN", name: "Amazon", kind: "stock", sector: "consumer" },
  { sym: "GOOGL", name: "Alphabet", kind: "stock", sector: "communication" },
  { sym: "META", name: "Meta", kind: "stock", sector: "communication" },
  { sym: "AVGO", name: "Broadcom", kind: "stock", sector: "semiconductors" },
  { sym: "BRK.B", name: "Berkshire Hathaway", kind: "stock", sector: "financials" },
  { sym: "TSLA", name: "Tesla", kind: "stock", sector: "consumer" },
  { sym: "JPM", name: "JPMorgan Chase", kind: "stock", sector: "financials" },
  { sym: "AMD", name: "AMD", kind: "stock", sector: "semiconductors" },
  { sym: "MU", name: "Micron", kind: "stock", sector: "semiconductors" },
  { sym: "SPY", name: "S&P 500 ETF (about 500 companies)", kind: "fund", sector: "broad market" },
  { sym: "QQQ", name: "Nasdaq-100 ETF", kind: "fund", sector: "broad market" },
  { sym: "BILL", name: "Tokenized T-bill", kind: "bill", sector: "treasuries" },
  { sym: "USDG", name: "Cash (USDG)", kind: "cash", sector: "cash" },
];

export const BASE_WEIGHTS: Record<string, number> = {
  NVDA: 13.5, MSFT: 12.0, AAPL: 11.5, AMZN: 8.0, GOOGL: 7.5, META: 6.0, AVGO: 5.0,
  "BRK.B": 4.5, TSLA: 4.0, JPM: 3.5, AMD: 0, MU: 0, SPY: 0, QQQ: 0, BILL: 20.0, USDG: 4.5,
};

export const SECTORS = [...new Set(ASSETS.filter((a) => a.kind === "stock").map((a) => a.sector))];

export const capOf = (a: Asset): number | null => (a.kind === "stock" ? LIMITS.capStockPct : a.kind === "fund" ? LIMITS.capFundPct : a.kind === "bill" ? LIMITS.capBillPct : null);

export interface Scenario {
  id: string;
  name: string;
  blurb: string;
  macro: { score: number; label: string; read: string; bias: string };
  quant: { read: string; signal: string; expectedSlippagePct: number; staleFeed?: string };
  proposal: { sells: Record<string, number>; buys: Record<string, number>; case: string };
}

export const SCENARIOS: Scenario[] = [
  {
    id: "hot_cpi", name: "Hot CPI print", blurb: "Core CPI comes in above forecast two weeks before an FOMC meeting.",
    macro: { score: 0.71, label: "risk-off", read: "Core CPI beat by 0.3 points and futures stopped pricing a cut. High-multiple tech carries the most downside.", bias: "underweight high-multiple tech, overweight T-bills" },
    quant: { read: "NVDA 20-day vol jumped from 38% to 52%; basket correlation 0.78, highest in 60 days.", signal: "momentum negative in NVDA, TSLA, META", expectedSlippagePct: 0.4 },
    proposal: { sells: { NVDA: 2.5, TSLA: 1.5, META: 1.0, AVGO: 1.0 }, buys: { BILL: 4.5, USDG: 1.5 }, case: "Rotate 6.0% of NAV out of the most rate-sensitive names into T-bills and cash." },
  },
  {
    id: "chip_earnings", name: "Strong chip earnings", blurb: "Two chipmakers in the basket beat revenue guidance; inflation is unremarkable.",
    macro: { score: 0.36, label: "risk-on", read: "Nothing in the macro data argues for defense. NVDA and AVGO filings show revenue above guidance.", bias: "overweight semiconductors" },
    quant: { read: "Volatility steady; RSI in the low 60s; pools deep enough for the size.", signal: "momentum positive in NVDA, AVGO", expectedSlippagePct: 0.3 },
    proposal: { sells: { BILL: 3.0 }, buys: { NVDA: 2.0, AVGO: 1.0 }, case: "Sell 3.0% of NAV in T-bills; add 2.0% to NVDA and 1.0% to AVGO." },
  },
  {
    id: "thin_liquidity", name: "Thin weekend liquidity", blurb: "A rotation looks right, but pools for two names are shallow over the weekend.",
    macro: { score: 0.52, label: "neutral", read: "META's 10-Q points to slower ad growth. A small move toward MSFT makes sense.", bias: "slight tilt from META to MSFT" },
    quant: { read: "Selling 2% of NAV in META costs about 1.8% in price impact right now.", signal: "META weak, MSFT steady", expectedSlippagePct: 1.8 },
    proposal: { sells: { META: 2.0 }, buys: { MSFT: 2.0 }, case: "Sell 2.0% of NAV in META and buy 2.0% of MSFT." },
  },
  {
    id: "paused_feed", name: "Paused feed (corporate action)", blurb: "TSLA's price feed is paused for a stock split; its last update is 26 hours old.",
    macro: { score: 0.48, label: "neutral", read: "No macro reason to move. The split changes the share count, not the value.", bias: "none" },
    quant: { read: "TSLA's feed hasn't updated in 26 hours while the split multiplier is applied.", signal: "no usable TSLA price", expectedSlippagePct: 0.3, staleFeed: "TSLA" },
    proposal: { sells: { AAPL: 1.0 }, buys: { GOOGL: 1.0 }, case: "A small 1.0% rotation from AAPL into GOOGL, which doesn't touch TSLA." },
  },
];
