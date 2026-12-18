/**
 * Market figures the v2.26 alert rules watch: an index's or a holding's daily
 * closes (Yahoo, the source the benchmarks already use) and the Bitcoin MVRV
 * Z-score.
 *
 * The Z-score is computed, not fetched: Coin Metrics' free community API (no
 * key) serves the market cap and the MVRV but not the realised cap, which is
 * the market cap over the MVRV. Checked against a published Z-score when this
 * was written (same value to 3 decimals). Every failure returns null: the
 * rule is then simply not evaluated that time.
 */
import { BENCHMARK_SYMBOLS } from "@/lib/domain/analytics-market";
import { mvrvZScore } from "@/lib/domain/alert-rule-kinds";
import { fetchExternal } from "@/lib/services/external-fetch";
import { fetchYFPriceHistory, resolveIsinToYahoo } from "@/lib/services/yahoo-finance";
import type { MarketIndex } from "@/app/generated/prisma/enums";

export const INDEX_SYMBOLS: Record<MarketIndex, string> = {
  MSCI_WORLD: BENCHMARK_SYMBOLS.msciWorld,
  SP500: BENCHMARK_SYMBOLS.sp500,
  CAC40: BENCHMARK_SYMBOLS.cac40,
};

/** Daily closes of an index, or of a holding from its ISIN; [] when unknown. */
export async function dailyCloses(target: { index: MarketIndex } | { isin: string }): Promise<{ close: number }[]> {
  if ("index" in target) return fetchYFPriceHistory(INDEX_SYMBOLS[target.index]);
  const resolved = await resolveIsinToYahoo(target.isin);
  return resolved ? fetchYFPriceHistory(resolved.symbol) : [];
}

// Every day since 2010 in one page (about 6 000 rows).
const COINMETRICS_BTC_URL =
  "https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=CapMrktCurUSD,CapMVRVCur&frequency=1d&page_size=10000&start_time=2010-01-01";

interface CoinMetricsRow {
  CapMrktCurUSD?: string;
  CapMVRVCur?: string;
}

/** Today's Bitcoin MVRV Z-score, or null when the source does not answer. */
export async function fetchBtcMvrvZScore(): Promise<number | null> {
  try {
    const res = await fetchExternal(COINMETRICS_BTC_URL, { next: { revalidate: 6 * 3600 } });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: CoinMetricsRow[] };
    const rows = (body.data ?? [])
      .map((r) => ({ marketCap: Number(r.CapMrktCurUSD), mvrv: Number(r.CapMVRVCur) }))
      .filter((r) => Number.isFinite(r.marketCap) && Number.isFinite(r.mvrv));
    return mvrvZScore(rows);
  } catch {
    return null;
  }
}
