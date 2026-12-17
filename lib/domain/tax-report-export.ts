/**
 * The serialized (no BigInt) payload the tax-report export is built from.
 *
 * Moved out of components/shared/export-tax-report-button.tsx at v2.12.5
 * together with its builder (lib/utils/tax-report-markdown.ts), the same
 * split accounts-export.ts and analytics-export.ts went through at v2.10.x -
 * a builder in lib/ cannot import its input type back out of a component.
 */
export type TaxReportExportData = {
  year: number;
  totalRealizedGainCents: number;
  totalGainTaxCents: number;
  /** v2.24: last day to pay the year's tax on gains (France), ISO date. */
  taxDueDate: string | null;
  /** v2.24: earlier losses offset against the year's gains (France). */
  lossUsedCents: number;
  /** v2.24: the year's crypto disposals stayed under the 305 EUR exemption. */
  cryptoExempt: boolean;
  /** v2.24, France: a crypto sale of the year lacks what the global-portfolio method needs. */
  cryptoApproximate?: boolean;
  totalDividendsGrossCents: number;
  totalDividendsNetCents: number;
  totalInterestGrossCents: number;
  totalInterestNetCents: number;
  sales: {
    ticker: string;
    /** The instrument's name when the sale carries one (every synced sale does). */
    name: string | null;
    /** Proceeds still estimated: the broker's sale credit is not matched yet. */
    estimated: boolean;
    accountName: string;
    date: string;
    proceedsCents: number;
    costBasisCents: number;
    gainCents: number;
    taxCents: number;
  }[];
  dividends: { ticker: string | null; accountName: string; date: string; grossCents: number; netCents: number }[];
  interest: { accountName: string; date: string; grossCents: number; netCents: number }[];
};
