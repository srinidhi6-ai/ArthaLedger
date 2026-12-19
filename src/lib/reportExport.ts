import {
  ASSET_CLASS_META,
  convertCurrency,
  getTodayDateStr,
  type PortfolioMetrics,
} from './portfolioUtils';
import type {
  AssetClass,
  CurrencyCode,
  DailySnapshot,
  Holding,
  InvestorLifeProfile,
  MarketRecommendationData,
  StatementImportRecord,
} from '../types/portfolio';

export interface FullReportExportParams {
  investorName: string;
  investorEmail: string;
  holdings: Holding[];
  snapshots: DailySnapshot[];
  metrics: PortfolioMetrics;
  baseCurrency: CurrencyCode;
  usdToInr: number;
  lastDailySyncDate: string;
  lifeProfile?: InvestorLifeProfile;
  latestRecommendation?: MarketRecommendationData | null;
  statementImports: StatementImportRecord[];
}

function csvCell(value: unknown): string {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

function csvRow(cells: unknown[]): string {
  return cells.map(csvCell).join(',');
}

function triggerDownload(blob: Blob, fileName: string): string {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return fileName;
}

export interface AssetClassSummaryRow {
  assetClass: AssetClass;
  label: string;
  count: number;
  investedDisplay: number;
  valueDisplay: number;
  pnlDisplay: number;
  pnlPct: number;
  dayChangeDisplay: number;
  monthlySipDisplay: number;
  dividendDisplay: number;
  sharePct: number;
}

export function computeAssetClassBreakdown(
  holdings: Holding[],
  baseCurrency: CurrencyCode,
  usdToInr: number,
): AssetClassSummaryRow[] {
  const map = new Map<
    AssetClass,
    {
      count: number;
      investedDisplay: number;
      valueDisplay: number;
      dayChangeDisplay: number;
      monthlySipDisplay: number;
      dividendDisplay: number;
    }
  >();

  let totalValueDisplay = 0;

  for (const h of holdings) {
    const val = convertCurrency(h.quantity * h.currentPrice, h.currency, baseCurrency, usdToInr);
    const cost = convertCurrency(h.quantity * h.avgCost, h.currency, baseCurrency, usdToInr);
    const prevClose = h.previousClose || h.currentPrice;
    const dayDelta = convertCurrency(
      (h.currentPrice - prevClose) * h.quantity,
      h.currency,
      baseCurrency,
      usdToInr,
    );
    const sip =
      (h.sipAmount ?? 0) > 0
        ? convertCurrency(h.sipAmount ?? 0, h.currency, baseCurrency, usdToInr)
        : 0;
    const div =
      (h.dividendValue ?? 0) > 0
        ? convertCurrency(h.dividendValue ?? 0, h.currency, baseCurrency, usdToInr)
        : 0;

    totalValueDisplay += val;
    const existing = map.get(h.assetClass) || {
      count: 0,
      investedDisplay: 0,
      valueDisplay: 0,
      dayChangeDisplay: 0,
      monthlySipDisplay: 0,
      dividendDisplay: 0,
    };
    existing.count += 1;
    existing.investedDisplay += cost;
    existing.valueDisplay += val;
    existing.dayChangeDisplay += dayDelta;
    existing.monthlySipDisplay += sip;
    existing.dividendDisplay += div;
    map.set(h.assetClass, existing);
  }

  return Array.from(map.entries())
    .map(([assetClass, row]) => {
      const pnlDisplay = row.valueDisplay - row.investedDisplay;
      const pnlPct = row.investedDisplay > 0 ? (pnlDisplay / row.investedDisplay) * 100 : 0;
      const sharePct = totalValueDisplay > 0 ? (row.valueDisplay / totalValueDisplay) * 100 : 0;
      return {
        assetClass,
        label: ASSET_CLASS_META[assetClass]?.label || assetClass,
        count: row.count,
        investedDisplay: row.investedDisplay,
        valueDisplay: row.valueDisplay,
        pnlDisplay,
        pnlPct,
        dayChangeDisplay: row.dayChangeDisplay,
        monthlySipDisplay: row.monthlySipDisplay,
        dividendDisplay: row.dividendDisplay,
        sharePct,
      };
    })
    .sort((a, b) => b.valueDisplay - a.valueDisplay);
}

export function exportFullReportToCsv(params: FullReportExportParams): string {
  const {
    investorName,
    investorEmail,
    holdings,
    snapshots,
    metrics,
    baseCurrency,
    usdToInr,
    lastDailySyncDate,
    lifeProfile,
    latestRecommendation,
  } = params;

  const today = getTodayDateStr();
  const divisor = baseCurrency === 'INR' ? 1 : usdToInr > 0 ? usdToInr : 85;
  const lines: string[] = [];

  lines.push(csvRow(['ArthaLedger - Full Investment Report']));
  lines.push(
    csvRow([
      'Investor',
      investorName || investorEmail,
      'Email',
      investorEmail,
      'Report Date',
      today,
      'Base Currency',
      baseCurrency,
      'USD/INR',
      usdToInr.toFixed(2),
      'Last Daily Sync',
      lastDailySyncDate || 'Pending',
    ]),
  );
  lines.push('');

  // Portfolio Summary
  lines.push(csvRow(['PORTFOLIO SUMMARY']));
  lines.push(
    csvRow([
      `Consolidated Net Worth (${baseCurrency})`,
      `Total Invested Cost (${baseCurrency})`,
      `Unrealized P&L (${baseCurrency})`,
      'Unrealized P&L %',
      `Day Change (${baseCurrency})`,
      'Day Change %',
      `Monthly SIP (${baseCurrency})`,
      `Recorded Dividends (${baseCurrency})`,
      'Weighted Yield %',
      'Total Holdings',
    ]),
  );
  const netWorthDisplay = baseCurrency === 'INR' ? metrics.totalValueInr : metrics.totalValueUsd;
  lines.push(
    csvRow([
      netWorthDisplay.toFixed(2),
      (metrics.totalCostInr / divisor).toFixed(2),
      (metrics.unrealizedPnlInr / divisor).toFixed(2),
      `${metrics.unrealizedPnlPct.toFixed(2)}%`,
      (metrics.dayChangeInr / divisor).toFixed(2),
      `${metrics.dayChangePct.toFixed(2)}%`,
      (metrics.totalMonthlySipInr / divisor).toFixed(2),
      (metrics.totalDividendInr / divisor).toFixed(2),
      `${metrics.weightedYieldPct.toFixed(2)}%`,
      holdings.length,
    ]),
  );
  lines.push('');

  // Investment Type Totals
  const assetBreakdown = computeAssetClassBreakdown(holdings, baseCurrency, usdToInr);
  lines.push(csvRow(['TOTALS BY INVESTMENT TYPE']));
  lines.push(
    csvRow([
      'Investment Type',
      'Holdings Count',
      `Invested Cost (${baseCurrency})`,
      `Current Value (${baseCurrency})`,
      `Total P&L (${baseCurrency})`,
      'Total P&L %',
      `Day Change (${baseCurrency})`,
      `Monthly SIP (${baseCurrency})`,
      `Dividends (${baseCurrency})`,
      'Portfolio Share %',
    ]),
  );
  for (const row of assetBreakdown) {
    lines.push(
      csvRow([
        row.label,
        row.count,
        row.investedDisplay.toFixed(2),
        row.valueDisplay.toFixed(2),
        row.pnlDisplay.toFixed(2),
        `${row.pnlPct.toFixed(2)}%`,
        row.dayChangeDisplay.toFixed(2),
        row.monthlySipDisplay.toFixed(2),
        row.dividendDisplay.toFixed(2),
        `${row.sharePct.toFixed(2)}%`,
      ]),
    );
  }
  lines.push('');

  // Family Breakdown
  if (metrics.relationBreakdown.length > 0) {
    const totalInr = metrics.totalValueInr > 0 ? metrics.totalValueInr : 1;
    lines.push(csvRow(['FAMILY OWNERSHIP BREAKDOWN']));
    lines.push(
      csvRow([
        'Relation',
        'Holdings Count',
        `Current Value (${baseCurrency})`,
        'Portfolio Share %',
        `Monthly SIP (${baseCurrency})`,
      ]),
    );
    for (const rel of metrics.relationBreakdown) {
      lines.push(
        csvRow([
          rel.relation,
          rel.count,
          (rel.valueInr / divisor).toFixed(2),
          `${((rel.valueInr / totalInr) * 100).toFixed(2)}%`,
          (rel.sipInr / divisor).toFixed(2),
        ]),
      );
    }
    lines.push('');
  }

  // Full Holdings Ledger
  const sortedHoldings = [...holdings].sort((a, b) => {
    const valA = convertCurrency(a.quantity * a.currentPrice, a.currency, baseCurrency, usdToInr);
    const valB = convertCurrency(b.quantity * b.currentPrice, b.currency, baseCurrency, usdToInr);
    return valB - valA;
  });

  lines.push(csvRow([`COMPLETE HOLDINGS LEDGER (${sortedHoldings.length})`]));
  lines.push(
    csvRow([
      'Asset Name',
      'Symbol',
      'Asset Class',
      'Geography',
      'Native Currency',
      'Exchange',
      'Owner Relation',
      'Holder Name',
      'Quantity',
      'Avg Cost (Native)',
      'Current Price (Native)',
      'Previous Close (Native)',
      `Invested Cost (${baseCurrency})`,
      `Current Value (${baseCurrency})`,
      `Unrealized P&L (${baseCurrency})`,
      'Unrealized P&L %',
      `Day Change (${baseCurrency})`,
      'Monthly SIP (Native)',
      'SIP Day',
      'Dividend Cutoff Date',
      'Dividend Value (Native)',
      'Yield / Coupon %',
      'Maturity Date',
      'Last Price Date',
      'Source',
      'Notes',
    ]),
  );

  for (const h of sortedHoldings) {
    const valDisplay = convertCurrency(h.quantity * h.currentPrice, h.currency, baseCurrency, usdToInr);
    const costDisplay = convertCurrency(h.quantity * h.avgCost, h.currency, baseCurrency, usdToInr);
    const pnlDisplay = valDisplay - costDisplay;
    const pnlPct = costDisplay > 0 ? (pnlDisplay / costDisplay) * 100 : 0;
    const prevClose = h.previousClose || h.currentPrice;
    const dayDisplay = convertCurrency(
      (h.currentPrice - prevClose) * h.quantity,
      h.currency,
      baseCurrency,
      usdToInr,
    );

    lines.push(
      csvRow([
        h.name,
        h.symbol,
        ASSET_CLASS_META[h.assetClass]?.label || h.assetClass,
        h.geography,
        h.currency,
        h.exchange,
        h.ownerRelation || 'Self',
        h.holderName || '',
        h.quantity,
        h.avgCost,
        h.currentPrice,
        prevClose,
        costDisplay.toFixed(2),
        valDisplay.toFixed(2),
        pnlDisplay.toFixed(2),
        `${pnlPct.toFixed(2)}%`,
        dayDisplay.toFixed(2),
        h.sipAmount ?? 0,
        h.sipDay || '',
        h.dividendCutoffDate || '',
        h.dividendValue ?? 0,
        h.couponRate,
        h.maturityDate || '',
        h.lastPriceDate || '',
        h.source,
        h.notes || '',
      ]),
    );
  }
  lines.push('');

  // Daily Valuation History
  if (snapshots.length > 0) {
    lines.push(csvRow([`DAILY VALUATION HISTORY (${snapshots.length} SNAPSHOTS)`]));
    lines.push(
      csvRow([
        'Date',
        'Total Value (INR)',
        'Total Cost (INR)',
        'Total Value (USD)',
        'Day Change (INR)',
        'USD/INR Rate',
        'Holdings Count',
      ]),
    );
    for (const s of snapshots) {
      lines.push(
        csvRow([
          s.date,
          s.totalValueInr.toFixed(2),
          s.totalCostInr.toFixed(2),
          s.totalValueUsd.toFixed(2),
          s.dayChangeInr.toFixed(2),
          s.usdToInr.toFixed(2),
          s.holdingsCount,
        ]),
      );
    }
    lines.push('');
  }

  // Life Profile & Recommendations
  if (lifeProfile) {
    lines.push(csvRow(['INVESTOR & FAMILY LIFE PROFILE']));
    lines.push(
      csvRow([
        'Investor Age',
        lifeProfile.investorAge,
        'Target Retirement Age',
        lifeProfile.retirementTargetAge,
        'Marital Status',
        lifeProfile.maritalStatus,
        'Dependents',
        lifeProfile.dependentsCount,
        'Risk Appetite',
        lifeProfile.riskAppetite,
        'Employment Stability',
        lifeProfile.employmentStability,
        'Emergency Fund (Months)',
        lifeProfile.emergencyFundMonths,
        `Monthly Household Expense (${baseCurrency})`,
        lifeProfile.monthlyHouseholdExpense,
        'Upcoming Goals',
        lifeProfile.upcomingGoals,
      ]),
    );
    lines.push('');
  }

  if (latestRecommendation?.holdingAnalyses && latestRecommendation.holdingAnalyses.length > 0) {
    lines.push(csvRow([`PER-INVESTMENT RECOMMENDATIONS (${latestRecommendation.generatedDate})`]));
    lines.push(
      csvRow(['Name', 'Symbol', 'Owner', 'Verdict', 'Role', 'Analysis', 'Recommended Action', 'SIP Guidance']),
    );
    for (const item of latestRecommendation.holdingAnalyses) {
      lines.push(
        csvRow([
          item.name,
          item.symbol,
          item.ownerRelation,
          item.verdict,
          item.portfolioRole,
          item.analysis,
          item.recommendedAction,
          item.sipGuidance,
        ]),
      );
    }
  }

  const fileName = `ArthaLedger-Investment-Report-${today}.csv`;
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  return triggerDownload(blob, fileName);
}

export function exportFullReportToJson(params: FullReportExportParams): string {
  const today = getTodayDateStr();
  const assetBreakdown = computeAssetClassBreakdown(
    params.holdings,
    params.baseCurrency,
    params.usdToInr,
  );

  const payload = {
    reportTitle: 'ArthaLedger Full Investment Report',
    exportedAt: new Date().toISOString(),
    reportDate: today,
    investor: {
      name: params.investorName || params.investorEmail,
      email: params.investorEmail,
    },
    settings: {
      baseCurrency: params.baseCurrency,
      usdToInr: params.usdToInr,
      lastDailySyncDate: params.lastDailySyncDate,
    },
    summaryMetrics: params.metrics,
    investmentTypeTotals: assetBreakdown,
    holdings: params.holdings,
    dailyValuationSnapshots: params.snapshots,
    lifeProfile: params.lifeProfile ?? null,
    latestRecommendation: params.latestRecommendation ?? null,
    statementImports: params.statementImports,
  };

  const fileName = `ArthaLedger-Investment-Report-${today}.json`;
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8;',
  });
  return triggerDownload(blob, fileName);
}
