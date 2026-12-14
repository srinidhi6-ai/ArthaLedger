import React, { useMemo, useState } from 'react';
import { Check, Download, Printer, X } from 'lucide-react';
import { exportPortfolioToPdf } from '../lib/pdfExport';
import {
  ASSET_CLASS_META,
  convertCurrency,
  formatMoney,
  formatPct,
  formatSignedMoney,
  getTodayDateStr,
  type PortfolioMetrics,
} from '../lib/portfolioUtils';
import type {
  CurrencyCode,
  Holding,
  InvestorLifeProfile,
  MarketRecommendationData,
  StatementImportRecord,
} from '../types/portfolio';

interface PortfolioPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  investorName: string;
  investorEmail: string;
  holdings: Holding[];
  metrics: PortfolioMetrics;
  baseCurrency: CurrencyCode;
  usdToInr: number;
  lastDailySyncDate: string;
  lifeProfile?: InvestorLifeProfile;
  latestRecommendation?: MarketRecommendationData | null;
  statementImports: StatementImportRecord[];
}

export const PortfolioPrintModal: React.FC<PortfolioPrintModalProps> = ({
  isOpen,
  onClose,
  investorName,
  investorEmail,
  holdings,
  metrics,
  baseCurrency,
  usdToInr,
  lastDailySyncDate,
  lifeProfile,
  latestRecommendation,
  statementImports,
}) => {
  const [downloadedFile, setDownloadedFile] = useState<string | null>(null);

  const today = getTodayDateStr();
  const divisor = baseCurrency === 'INR' ? 1 : usdToInr > 0 ? usdToInr : 85;
  const secondaryCurrency: CurrencyCode = baseCurrency === 'INR' ? 'USD' : 'INR';
  const netWorthPrimary =
    baseCurrency === 'INR' ? metrics.totalValueInr : metrics.totalValueUsd;
  const netWorthSecondary =
    baseCurrency === 'INR' ? metrics.totalValueUsd : metrics.totalValueInr;
  const costDisplay = metrics.totalCostInr / divisor;
  const pnlDisplay = metrics.unrealizedPnlInr / divisor;
  const dayChangeDisplay = metrics.dayChangeInr / divisor;
  const sipDisplay = metrics.totalMonthlySipInr / divisor;
  const totalInr = metrics.totalValueInr > 0 ? metrics.totalValueInr : 1;

  const sortedHoldings = useMemo(
    () =>
      [...holdings].sort((a, b) => {
        const valA = convertCurrency(a.quantity * a.currentPrice, a.currency, baseCurrency, usdToInr);
        const valB = convertCurrency(b.quantity * b.currentPrice, b.currency, baseCurrency, usdToInr);
        return valB - valA;
      }),
    [holdings, baseCurrency, usdToInr],
  );

  if (!isOpen) return null;

  const handleDownloadPdf = () => {
    const fileName = exportPortfolioToPdf({
      investorName,
      investorEmail,
      holdings,
      metrics,
      baseCurrency,
      usdToInr,
      lastDailySyncDate,
      lifeProfile,
      latestRecommendation,
      statementImports,
    });
    setDownloadedFile(fileName);
    setTimeout(() => setDownloadedFile(null), 4000);
  };

  const handleBrowserPrint = () => {
    window.print();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 overflow-y-auto p-4 md:p-8 print-container-reset"
      role="dialog"
      aria-modal="true"
      aria-labelledby="print-modal-title"
    >
      <div className="max-w-[1160px] mx-auto bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden print-container-reset">
        {/* Interactive Modal Toolbar (hidden during printing) */}
        <div className="no-print sticky top-0 z-10 bg-white border-b border-slate-200 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 id="print-modal-title" className="text-base font-semibold text-slate-900">
              Full Portfolio Print &amp; PDF Report
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Complete consolidated ledger across {holdings.length} holdings, family allocations,
              life status, and strategy insights
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {downloadedFile && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 mr-1">
                <Check className="w-3.5 h-3.5" />
                Saved {downloadedFile}
              </span>
            )}

            <button
              type="button"
              onClick={handleDownloadPdf}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download PDF File</span>
            </button>

            <button
              type="button"
              onClick={handleBrowserPrint}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print / Save as PDF</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close print preview"
              className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Printable Document Body */}
        <div id="portfolio-print-sheet" className="p-6 md:p-8 space-y-6 bg-white text-slate-900">
          {/* Document Header */}
          <header className="border-b border-slate-300 pb-4 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-teal-700">
                ArthaLedger
              </div>
              <h1 className="font-display text-2xl font-bold text-slate-900 mt-0.5">
                Consolidated Portfolio Statement
              </h1>
              <div className="text-xs text-slate-600 mt-1">
                {investorName || investorEmail} · {investorEmail}
              </div>
            </div>

            <div className="text-xs font-mono tabular-nums text-slate-600 sm:text-right space-y-0.5">
              <div>Statement Date: {today}</div>
              <div>
                Base Currency: {baseCurrency} · USD/INR ₹{usdToInr.toFixed(2)}
              </div>
              <div>Last Daily Sync: {lastDailySyncDate || 'Pending'}</div>
            </div>
          </header>

          {/* 4-Column Executive KPI Row */}
          <section className="grid grid-cols-2 lg:grid-cols-4 print:grid-cols-4 gap-3 print-avoid-break">
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-[11px] font-medium text-slate-500">Consolidated Net Worth</div>
              <div className="font-mono tabular-nums text-lg font-bold text-slate-900 mt-1">
                {formatMoney(netWorthPrimary, baseCurrency)}
              </div>
              <div className="font-mono tabular-nums text-[11px] text-slate-500 mt-0.5">
                {formatMoney(netWorthSecondary, secondaryCurrency)} equivalent
              </div>
            </div>

            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-[11px] font-medium text-slate-500">Unrealized P&amp;L</div>
              <div
                className={`font-mono tabular-nums text-lg font-bold mt-1 ${
                  pnlDisplay >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {formatSignedMoney(pnlDisplay, baseCurrency)}
              </div>
              <div className="font-mono tabular-nums text-[11px] text-slate-500 mt-0.5">
                {formatPct(metrics.unrealizedPnlPct)} on {formatMoney(costDisplay, baseCurrency, true)} cost
              </div>
            </div>

            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-[11px] font-medium text-slate-500">Daily Change</div>
              <div
                className={`font-mono tabular-nums text-lg font-bold mt-1 ${
                  dayChangeDisplay >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {formatSignedMoney(dayChangeDisplay, baseCurrency)}
              </div>
              <div className="font-mono tabular-nums text-[11px] text-slate-500 mt-0.5">
                {formatPct(metrics.dayChangePct)} vs previous close
              </div>
            </div>

            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-[11px] font-medium text-slate-500">Monthly SIP &amp; Yield</div>
              <div className="font-mono tabular-nums text-lg font-bold text-slate-900 mt-1">
                {formatMoney(sipDisplay, baseCurrency)}/mo
              </div>
              <div className="font-mono tabular-nums text-[11px] text-slate-500 mt-0.5">
                {holdings.length} holdings · {metrics.weightedYieldPct.toFixed(2)}% p.a. yield
              </div>
            </div>
          </section>

          {/* Allocations & Family Ownership Tables */}
          <section className="grid grid-cols-1 md:grid-cols-2 print:grid-cols-2 gap-5 print-avoid-break">
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-900">
                Asset Class &amp; Geography Mix
              </div>
              <table className="w-full text-xs border-collapse">
                <tbody className="divide-y divide-slate-100">
                  {[
                    { label: 'Equities (IN / US / Global)', val: metrics.equityValueInr },
                    { label: 'Retirement (NPS / EPF)', val: metrics.retirementValueInr },
                    { label: 'Fixed Income & Bonds', val: metrics.fixedIncomeValueInr },
                    { label: 'Real Assets (REITs / InvITs)', val: metrics.realAssetsValueInr },
                    { label: 'Region: India', val: metrics.indiaValueInr },
                    { label: 'Region: United States', val: metrics.usValueInr },
                    { label: 'Region: Global', val: metrics.globalValueInr },
                  ].map((row) => (
                    <tr key={row.label}>
                      <td className="py-2 px-4 text-slate-700">{row.label}</td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-900">
                        {formatMoney(row.val / divisor, baseCurrency, true)}
                      </td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-500 w-16">
                        {((row.val / totalInr) * 100).toFixed(1)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-900">
                Family Ownership Breakdown
              </div>
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 px-4 text-left font-medium">Owner</th>
                    <th className="py-2 px-3 text-right font-medium">Items</th>
                    <th className="py-2 px-3 text-right font-medium">Value</th>
                    <th className="py-2 px-3 text-right font-medium">Share</th>
                    <th className="py-2 px-4 text-right font-medium">SIP/mo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {metrics.relationBreakdown.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-4 px-4 text-center text-slate-400">
                        No holdings recorded.
                      </td>
                    </tr>
                  ) : (
                    metrics.relationBreakdown.map((item) => (
                      <tr key={item.relation}>
                        <td className="py-2 px-4 font-medium text-slate-900">{item.relation}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                          {item.count}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-900">
                          {formatMoney(item.valueInr / divisor, baseCurrency, true)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-500">
                          {((item.valueInr / totalInr) * 100).toFixed(1)}%
                        </td>
                        <td className="py-2 px-4 text-right font-mono tabular-nums text-teal-700">
                          {item.sipInr > 0
                            ? formatMoney(item.sipInr / divisor, baseCurrency, true)
                            : '-'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Complete Holdings Ledger */}
          <section className="border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-900">
              Complete Holdings Ledger ({holdings.length} Assets)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                    <th className="py-2.5 px-3 text-left font-medium">Asset &amp; Class</th>
                    <th className="py-2.5 px-3 text-left font-medium">Owner</th>
                    <th className="py-2.5 px-3 text-right font-medium">Qty</th>
                    <th className="py-2.5 px-3 text-right font-medium">Avg Cost</th>
                    <th className="py-2.5 px-3 text-right font-medium">Price</th>
                    <th className="py-2.5 px-3 text-right font-medium">Value ({baseCurrency})</th>
                    <th className="py-2.5 px-3 text-right font-medium">Unrealized P&amp;L</th>
                    <th className="py-2.5 px-3 text-right font-medium">SIP / Yield</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedHoldings.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 px-4 text-center text-slate-400">
                        No holdings recorded yet.
                      </td>
                    </tr>
                  ) : (
                    sortedHoldings.map((h) => {
                      const valDisplay = convertCurrency(
                        h.quantity * h.currentPrice,
                        h.currency,
                        baseCurrency,
                        usdToInr,
                      );
                      const costRow = convertCurrency(
                        h.quantity * h.avgCost,
                        h.currency,
                        baseCurrency,
                        usdToInr,
                      );
                      const pnlRow = valDisplay - costRow;
                      const pnlPctRow = costRow > 0 ? (pnlRow / costRow) * 100 : 0;

                      return (
                        <tr key={h.id}>
                          <td className="py-2.5 px-3">
                            <div className="font-medium text-slate-900">{h.name}</div>
                            <div className="text-[11px] text-slate-500 font-mono">
                              {h.symbol} · {ASSET_CLASS_META[h.assetClass]?.shortLabel || h.assetClass} ·{' '}
                              {h.geography}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                            {h.ownerRelation || 'Self'}
                            {h.holderName ? ` (${h.holderName})` : ''}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900">
                            {h.quantity.toLocaleString('en-IN', { maximumFractionDigits: 4 })}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {formatMoney(h.avgCost, h.currency)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                            {formatMoney(h.currentPrice, h.currency)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                            {formatMoney(valDisplay, baseCurrency)}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap ${
                              pnlRow >= 0 ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            <div>{formatSignedMoney(pnlRow, baseCurrency)}</div>
                            <div className="text-[11px]">{formatPct(pnlPctRow)}</div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            <div>
                              {(h.sipAmount ?? 0) > 0
                                ? `${formatMoney(h.sipAmount ?? 0, h.currency)}/mo`
                                : '-'}
                            </div>
                            {h.couponRate > 0 && (
                              <div className="text-[11px] text-slate-500">
                                {h.couponRate.toFixed(2)}% p.a.
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Investor & Family Life Status */}
          {lifeProfile && (
            <section className="border border-slate-200 rounded-lg p-4 space-y-2 print-avoid-break">
              <div className="text-xs font-semibold text-slate-900">
                Investor &amp; Family Life Status Profile
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 print:grid-cols-3 gap-3 text-xs text-slate-700">
                <div>
                  <span className="text-slate-500">Age / Retirement:</span>{' '}
                  <span className="font-mono tabular-nums text-slate-900">
                    {lifeProfile.investorAge} / Retire {lifeProfile.retirementTargetAge}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Family Stage:</span>{' '}
                  <span className="text-slate-900">
                    {lifeProfile.maritalStatus} · {lifeProfile.dependentsCount} dependents
                    {lifeProfile.childrenAges ? ` (${lifeProfile.childrenAges})` : ''}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Risk &amp; Stability:</span>{' '}
                  <span className="text-slate-900">
                    {lifeProfile.riskAppetite} · {lifeProfile.employmentStability}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Emergency &amp; Expense:</span>{' '}
                  <span className="font-mono tabular-nums text-slate-900">
                    {lifeProfile.emergencyFundMonths} mo ·{' '}
                    {formatMoney(lifeProfile.monthlyHouseholdExpense, baseCurrency)}/mo
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Tax &amp; Insurance:</span>{' '}
                  <span className="text-slate-900">
                    {lifeProfile.taxResidencyAndBracket || '-'} ·{' '}
                    {lifeProfile.familyHealthAndInsurance || '-'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Liabilities &amp; Goals:</span>{' '}
                  <span className="text-slate-900">
                    {lifeProfile.majorLiabilities || 'None'} · {lifeProfile.upcomingGoals || 'None'}
                  </span>
                </div>
              </div>
            </section>
          )}

          {/* Latest Strategy & Item-by-Item Recommendations */}
          {latestRecommendation && (
            <section className="space-y-4">
              <div className="border border-slate-200 rounded-lg p-4 space-y-3 print-avoid-break">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-900">
                    Portfolio Strategy &amp; Market Recommendations
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500">
                    Generated {latestRecommendation.generatedDate}
                  </div>
                </div>
                <p className="text-xs leading-relaxed text-slate-700">
                  {latestRecommendation.summary}
                </p>
                <div className="grid grid-cols-1 md:grid-cols-3 print:grid-cols-3 gap-4 pt-2 border-t border-slate-100 text-xs">
                  <div>
                    <div className="font-semibold text-slate-900 mb-1">India Markets</div>
                    <p className="text-slate-600 leading-relaxed">
                      {latestRecommendation.indiaOutlook}
                    </p>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-900 mb-1">US Markets</div>
                    <p className="text-slate-600 leading-relaxed">
                      {latestRecommendation.usOutlook}
                    </p>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-900 mb-1">Global Markets</div>
                    <p className="text-slate-600 leading-relaxed">
                      {latestRecommendation.globalOutlook}
                    </p>
                  </div>
                </div>
              </div>

              {latestRecommendation.holdingAnalyses &&
                latestRecommendation.holdingAnalyses.length > 0 && (
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-900">
                      Per-Investment Recommendations ({latestRecommendation.holdingAnalyses.length})
                    </div>
                    <table className="w-full text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                          <th className="py-2 px-3 text-left font-medium">Investment</th>
                          <th className="py-2 px-3 text-left font-medium">Owner</th>
                          <th className="py-2 px-3 text-left font-medium">Verdict</th>
                          <th className="py-2 px-3 text-left font-medium">Analysis</th>
                          <th className="py-2 px-3 text-left font-medium">Recommended Action &amp; SIP</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 align-top">
                        {latestRecommendation.holdingAnalyses.map((item, idx) => (
                          <tr key={item.holdingId || idx}>
                            <td className="py-2 px-3 font-medium text-slate-900">
                              {item.name}
                              <div className="text-[11px] font-mono text-slate-500">
                                {item.symbol}
                              </div>
                            </td>
                            <td className="py-2 px-3 text-slate-700 whitespace-nowrap">
                              {item.ownerRelation || 'Self'}
                            </td>
                            <td className="py-2 px-3 font-semibold text-teal-800 whitespace-nowrap">
                              {item.verdict.replace('_', ' ')}
                            </td>
                            <td className="py-2 px-3 text-slate-600 leading-relaxed">
                              {item.analysis}
                            </td>
                            <td className="py-2 px-3 text-slate-800 leading-relaxed">
                              <div>{item.recommendedAction}</div>
                              <div className="text-[11px] text-teal-700 mt-0.5">
                                {item.sipGuidance}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
            </section>
          )}

          {/* Recent Statement Imports */}
          {statementImports.length > 0 && (
            <section className="border border-slate-200 rounded-lg overflow-hidden print-avoid-break">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-900">
                Recent Statement Imports ({statementImports.length})
              </div>
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 px-4 text-left font-medium">File</th>
                    <th className="py-2 px-4 text-left font-medium">Institution / Broker</th>
                    <th className="py-2 px-4 text-left font-medium">Statement Date</th>
                    <th className="py-2 px-4 text-right font-medium">Items Applied</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {statementImports.slice(0, 10).map((imp) => (
                    <tr key={imp.id}>
                      <td className="py-2 px-4 font-medium text-slate-900">{imp.fileName}</td>
                      <td className="py-2 px-4 text-slate-600">{imp.brokerOrInstitution}</td>
                      <td className="py-2 px-4 font-mono tabular-nums text-slate-600">
                        {imp.statementDate}
                      </td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-900">
                        {imp.itemsCount}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
