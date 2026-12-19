import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  ASSET_CLASS_META,
  convertCurrency,
  formatPct,
  getTodayDateStr,
  type PortfolioMetrics,
} from './portfolioUtils';
import { computeAssetClassBreakdown } from './reportExport';
import type {
  CurrencyCode,
  DailySnapshot,
  Holding,
  InvestorLifeProfile,
  MarketRecommendationData,
  StatementImportRecord,
} from '../types/portfolio';

export interface PortfolioPdfExportParams {
  investorName: string;
  investorEmail: string;
  holdings: Holding[];
  snapshots?: DailySnapshot[];
  metrics: PortfolioMetrics;
  baseCurrency: CurrencyCode;
  usdToInr: number;
  lastDailySyncDate: string;
  lifeProfile?: InvestorLifeProfile;
  latestRecommendation?: MarketRecommendationData | null;
  statementImports: StatementImportRecord[];
}

function pdfSafeText(input: unknown): string {
  return String(input ?? '')
    .replaceAll('₹', 'INR ')
    .replaceAll('→', '->')
    .replaceAll('·', '-')
    .replaceAll('—', '-')
    .replaceAll('–', '-')
    .replace(/[^\x20-\x7E\n]/g, '')
    .trim();
}

function formatPdfMoney(amount: number, currency: CurrencyCode, compact = false): string {
  const abs = Math.abs(amount);
  const sign = amount < 0 ? '-' : '';
  if (currency === 'INR') {
    if (compact) {
      if (abs >= 1e7) return `${sign}INR ${(abs / 1e7).toFixed(2)} Cr`;
      if (abs >= 1e5) return `${sign}INR ${(abs / 1e5).toFixed(2)} L`;
    }
    return `${sign}INR ${abs.toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  if (compact && abs >= 1e6) {
    return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  }
  return `${sign}$${abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatPdfSignedMoney(amount: number, currency: CurrencyCode): string {
  const prefix = amount > 0 ? '+' : '';
  return `${prefix}${formatPdfMoney(amount, currency)}`;
}

function getFinalY(doc: jsPDF, fallback: number): number {
  const withAutoTable = doc as jsPDF & { lastAutoTable?: { finalY?: number } };
  return withAutoTable.lastAutoTable?.finalY ?? fallback;
}

export function exportPortfolioToPdf(params: PortfolioPdfExportParams): string {
  const {
    investorName,
    investorEmail,
    holdings,
    snapshots = [],
    metrics,
    baseCurrency,
    usdToInr,
    lastDailySyncDate,
    lifeProfile,
    latestRecommendation,
    statementImports,
  } = params;

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });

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
  const dividendDisplay = metrics.totalDividendInr / divisor;

  // Title Header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.setTextColor(15, 23, 42);
  doc.text('ArthaLedger - Consolidated Portfolio Statement', 14, 15);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(
    pdfSafeText(
      `Investor: ${investorName || investorEmail} (${investorEmail})  |  Generated: ${today}  |  Base Currency: ${baseCurrency}  |  USD/INR: ${usdToInr.toFixed(2)}  |  Last Daily Sync: ${lastDailySyncDate || 'Pending'}`,
    ),
    14,
    21,
  );

  // 1. Portfolio Summary Table
  autoTable(doc, {
    startY: 26,
    head: [['Consolidated Net Worth', 'Total Invested Cost', 'Unrealized P&L', 'Daily Change', 'Monthly SIP & Coverage']],
    body: [
      [
        `${formatPdfMoney(netWorthPrimary, baseCurrency)}\n(${formatPdfMoney(netWorthSecondary, secondaryCurrency)})`,
        formatPdfMoney(costDisplay, baseCurrency),
        `${formatPdfSignedMoney(pnlDisplay, baseCurrency)}\n(${formatPct(metrics.unrealizedPnlPct)})`,
        `${formatPdfSignedMoney(dayChangeDisplay, baseCurrency)}\n(${formatPct(metrics.dayChangePct)})`,
        `${formatPdfMoney(sipDisplay, baseCurrency)}/mo\n${holdings.length} holdings | ${metrics.weightedYieldPct.toFixed(2)}% yield`,
      ],
    ],
    theme: 'grid',
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 8.5, fontStyle: 'bold' },
    bodyStyles: { fontSize: 8.5, textColor: [15, 23, 42], cellPadding: 3 },
    margin: { left: 14, right: 14 },
  });

  // 2. Allocations & Family Breakdown
  let y = getFinalY(doc, 46) + 6;
  const totalInr = metrics.totalValueInr > 0 ? metrics.totalValueInr : 1;

  const allocRows = [
    ['Equity (India / US / Global)', formatPdfMoney(metrics.equityValueInr / divisor, baseCurrency, true), `${((metrics.equityValueInr / totalInr) * 100).toFixed(1)}%`],
    ['Retirement (NPS / EPF)', formatPdfMoney(metrics.retirementValueInr / divisor, baseCurrency, true), `${((metrics.retirementValueInr / totalInr) * 100).toFixed(1)}%`],
    ['Fixed Income & Bonds', formatPdfMoney(metrics.fixedIncomeValueInr / divisor, baseCurrency, true), `${((metrics.fixedIncomeValueInr / totalInr) * 100).toFixed(1)}%`],
    ['Real Assets (REITs / InvITs)', formatPdfMoney(metrics.realAssetsValueInr / divisor, baseCurrency, true), `${((metrics.realAssetsValueInr / totalInr) * 100).toFixed(1)}%`],
    ['Geography: India', formatPdfMoney(metrics.indiaValueInr / divisor, baseCurrency, true), `${((metrics.indiaValueInr / totalInr) * 100).toFixed(1)}%`],
    ['Geography: United States', formatPdfMoney(metrics.usValueInr / divisor, baseCurrency, true), `${((metrics.usValueInr / totalInr) * 100).toFixed(1)}%`],
    ['Geography: Global', formatPdfMoney(metrics.globalValueInr / divisor, baseCurrency, true), `${((metrics.globalValueInr / totalInr) * 100).toFixed(1)}%`],
  ];

  autoTable(doc, {
    startY: y,
    head: [['Allocation Bucket / Region', `Value (${baseCurrency})`, 'Share %']],
    body: allocRows,
    theme: 'striped',
    headStyles: { fillColor: [30, 41, 59], textColor: 255, fontSize: 8 },
    bodyStyles: { fontSize: 8, textColor: [15, 23, 42] },
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right' },
    },
    tableWidth: 132,
    margin: { left: 14 },
  });
  const allocEndY = getFinalY(doc, y + 30);

  if (metrics.relationBreakdown.length > 0) {
    const familyRows = metrics.relationBreakdown.map((item) => [
      pdfSafeText(item.relation),
      String(item.count),
      formatPdfMoney(item.valueInr / divisor, baseCurrency, true),
      `${((item.valueInr / totalInr) * 100).toFixed(1)}%`,
      item.sipInr > 0 ? `${formatPdfMoney(item.sipInr / divisor, baseCurrency, true)}/mo` : '-',
    ]);

    autoTable(doc, {
      startY: y,
      head: [['Family Owner', 'Items', `Value (${baseCurrency})`, 'Share %', 'Monthly SIP']],
      body: familyRows,
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59], textColor: 255, fontSize: 8 },
      bodyStyles: { fontSize: 8, textColor: [15, 23, 42] },
      columnStyles: {
        1: { halign: 'right' },
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right' },
      },
      tableWidth: 132,
      margin: { left: 151 },
    });
  }
  const familyEndY = getFinalY(doc, y + 30);

  // 2B. Totals by Investment Type
  const assetTypeBreakdown = computeAssetClassBreakdown(holdings, baseCurrency, usdToInr);
  if (assetTypeBreakdown.length > 0) {
    y = Math.max(allocEndY, familyEndY) + 7;
    if (y > 165) {
      doc.addPage();
      y = 16;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text('Totals by Investment Type', 14, y);

    autoTable(doc, {
      startY: y + 3,
      head: [[
        'Investment Type',
        'Count',
        `Invested (${baseCurrency})`,
        `Current Value (${baseCurrency})`,
        `Total P&L (${baseCurrency})`,
        'Monthly SIP',
        'Share %',
      ]],
      body: assetTypeBreakdown.map((row) => [
        pdfSafeText(row.label),
        String(row.count),
        formatPdfMoney(row.investedDisplay, baseCurrency),
        formatPdfMoney(row.valueDisplay, baseCurrency),
        `${formatPdfSignedMoney(row.pnlDisplay, baseCurrency)} (${formatPct(row.pnlPct)})`,
        row.monthlySipDisplay > 0 ? `${formatPdfMoney(row.monthlySipDisplay, baseCurrency)}/mo` : '-',
        `${row.sharePct.toFixed(1)}%`,
      ]),
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59], textColor: 255, fontSize: 7.8 },
      bodyStyles: { fontSize: 7.6, textColor: [15, 23, 42] },
      columnStyles: {
        1: { halign: 'right' },
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
      },
      margin: { left: 14, right: 14 },
    });
  }
  const typeEndY = getFinalY(doc, Math.max(allocEndY, familyEndY));

  // 3. Complete Holdings Ledger
  y = typeEndY + 8;
  if (y > 165) {
    doc.addPage();
    y = 16;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(`Complete Holdings Ledger (${holdings.length} Assets)`, 14, y);

  const sortedHoldings = [...holdings].sort((a, b) => {
    const valA = convertCurrency(a.quantity * a.currentPrice, a.currency, baseCurrency, usdToInr);
    const valB = convertCurrency(b.quantity * b.currentPrice, b.currency, baseCurrency, usdToInr);
    return valB - valA;
  });

  const holdingRows = sortedHoldings.map((h) => {
    const valDisplay = convertCurrency(h.quantity * h.currentPrice, h.currency, baseCurrency, usdToInr);
    const costDisplayRow = convertCurrency(h.quantity * h.avgCost, h.currency, baseCurrency, usdToInr);
    const pnlRow = valDisplay - costDisplayRow;
    const pnlPctRow = costDisplayRow > 0 ? (pnlRow / costDisplayRow) * 100 : 0;
    const ownerLabel = h.holderName
      ? `${h.ownerRelation || 'Self'} (${h.holderName})`
      : h.ownerRelation || 'Self';

    const divLabel =
      (h.dividendValue ?? 0) > 0 || h.dividendCutoffDate
        ? `${(h.dividendValue ?? 0) > 0 ? formatPdfMoney(h.dividendValue ?? 0, h.currency) : '-'}${
            h.dividendCutoffDate ? `\n${h.dividendCutoffDate}` : ''
          }`
        : '-';

    return [
      pdfSafeText(`${h.name}\n${h.symbol} | ${ASSET_CLASS_META[h.assetClass]?.shortLabel || h.assetClass} | ${h.geography}`),
      pdfSafeText(ownerLabel),
      `${h.quantity.toLocaleString('en-IN', { maximumFractionDigits: 4 })}`,
      formatPdfMoney(h.avgCost, h.currency),
      formatPdfMoney(h.currentPrice, h.currency),
      formatPdfMoney(valDisplay, baseCurrency),
      `${formatPdfSignedMoney(pnlRow, baseCurrency)}\n(${formatPct(pnlPctRow)})`,
      (h.sipAmount ?? 0) > 0 ? `${formatPdfMoney(h.sipAmount ?? 0, h.currency)}/mo` : '-',
      divLabel,
      h.couponRate > 0 ? `${h.couponRate.toFixed(2)}%` : '-',
    ];
  });

  autoTable(doc, {
    startY: y + 3,
    head: [[
      'Instrument',
      'Owner',
      'Qty',
      'Avg Cost',
      'Price',
      `Value (${baseCurrency})`,
      `Unrealized P&L (${baseCurrency})`,
      'SIP',
      'Dividend / Cutoff',
      'Yield',
    ]],
    body: holdingRows.length > 0 ? holdingRows : [['No holdings recorded yet.', '-', '-', '-', '-', '-', '-', '-', '-', '-']],
    foot: holdingRows.length > 0
      ? [[
          `Total (${holdings.length} holdings)`,
          '-',
          '-',
          formatPdfMoney(costDisplay, baseCurrency),
          '-',
          formatPdfMoney(netWorthPrimary, baseCurrency),
          `${formatPdfSignedMoney(pnlDisplay, baseCurrency)} (${formatPct(metrics.unrealizedPnlPct)})`,
          sipDisplay > 0 ? `${formatPdfMoney(sipDisplay, baseCurrency)}/mo` : '-',
          dividendDisplay > 0 ? formatPdfMoney(dividendDisplay, baseCurrency) : '-',
          `${metrics.weightedYieldPct.toFixed(2)}%`,
        ]]
      : undefined,
    theme: 'grid',
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 7.5, fontStyle: 'bold' },
    footStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontSize: 7.3, fontStyle: 'bold' },
    bodyStyles: { fontSize: 7.2, textColor: [15, 23, 42], cellPadding: 2.1 },
    columnStyles: {
      0: { cellWidth: 50 },
      1: { cellWidth: 22 },
      2: { halign: 'right', cellWidth: 16 },
      3: { halign: 'right', cellWidth: 24 },
      4: { halign: 'right', cellWidth: 24 },
      5: { halign: 'right', cellWidth: 29 },
      6: { halign: 'right', cellWidth: 33 },
      7: { halign: 'right', cellWidth: 24 },
      8: { halign: 'right', cellWidth: 30 },
      9: { halign: 'right', cellWidth: 13 },
    },
    margin: { left: 14, right: 14 },
  });

  // 3B. Recent Daily Valuation Snapshots
  if (snapshots.length > 0) {
    y = getFinalY(doc, y + 20) + 8;
    if (y > 175) {
      doc.addPage();
      y = 16;
    }
    const recentSnapshots = snapshots.slice(-15);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`Daily Valuation History (Last ${recentSnapshots.length} Snapshots)`, 14, y);

    autoTable(doc, {
      startY: y + 3,
      head: [[
        'Date',
        `Total Value (${baseCurrency})`,
        `Total Cost (${baseCurrency})`,
        `Day Change (${baseCurrency})`,
        'USD/INR',
        'Holdings',
      ]],
      body: recentSnapshots.map((s) => {
        const snapDiv = baseCurrency === 'INR' ? 1 : s.usdToInr > 0 ? s.usdToInr : divisor;
        const val = baseCurrency === 'INR' ? s.totalValueInr : s.totalValueUsd;
        return [
          s.date,
          formatPdfMoney(val, baseCurrency),
          formatPdfMoney(s.totalCostInr / snapDiv, baseCurrency),
          formatPdfSignedMoney(s.dayChangeInr / snapDiv, baseCurrency),
          s.usdToInr.toFixed(2),
          String(s.holdingsCount),
        ];
      }),
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59], textColor: 255, fontSize: 7.8 },
      bodyStyles: { fontSize: 7.5, textColor: [15, 23, 42] },
      columnStyles: {
        1: { halign: 'right' },
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
      },
      margin: { left: 14, right: 14 },
    });
  }

  // 4. Investor & Family Life Status (if saved)
  if (lifeProfile) {
    y = getFinalY(doc, y + 20) + 8;
    if (y > 175) {
      doc.addPage();
      y = 16;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text('Investor & Family Life Status Profile', 14, y);

    autoTable(doc, {
      startY: y + 3,
      head: [['Field', 'Value', 'Field', 'Value']],
      body: [
        [
          'Age / Target Retirement',
          `${lifeProfile.investorAge} yrs / Retire ${lifeProfile.retirementTargetAge}`,
          'Family & Dependents',
          pdfSafeText(`${lifeProfile.maritalStatus}, ${lifeProfile.dependentsCount} dependents${lifeProfile.childrenAges ? ` (${lifeProfile.childrenAges})` : ''}`),
        ],
        [
          'Risk Appetite / Stability',
          pdfSafeText(`${lifeProfile.riskAppetite} / ${lifeProfile.employmentStability}`),
          'Emergency Cushion & Expense',
          `${lifeProfile.emergencyFundMonths} months | ${formatPdfMoney(lifeProfile.monthlyHouseholdExpense, baseCurrency)}/mo`,
        ],
        [
          'Tax Bracket & Insurance',
          pdfSafeText(`${lifeProfile.taxResidencyAndBracket || '-'} | ${lifeProfile.familyHealthAndInsurance || '-'}`),
          'Major Liabilities & Goals',
          pdfSafeText(`${lifeProfile.majorLiabilities || 'None'} | Goals: ${lifeProfile.upcomingGoals || 'None'}`),
        ],
      ],
      theme: 'grid',
      headStyles: { fillColor: [30, 41, 59], textColor: 255, fontSize: 8 },
      bodyStyles: { fontSize: 7.8, textColor: [15, 23, 42] },
      columnStyles: {
        0: { fontStyle: 'bold', cellWidth: 42 },
        1: { cellWidth: 92 },
        2: { fontStyle: 'bold', cellWidth: 44 },
        3: { cellWidth: 91 },
      },
      margin: { left: 14, right: 14 },
    });
  }

  // 5. Latest Strategy & Individual Recommendations (if available)
  if (latestRecommendation) {
    y = getFinalY(doc, y + 20) + 8;
    if (y > 165) {
      doc.addPage();
      y = 16;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(
      `Portfolio Strategy & Recommendations (${latestRecommendation.generatedDate})`,
      14,
      y,
    );

    autoTable(doc, {
      startY: y + 3,
      head: [['Regional / Overall Strategy', 'Summary & Key Actions']],
      body: [
        ['Overall Synthesis', pdfSafeText(latestRecommendation.summary)],
        [
          'India Markets',
          pdfSafeText(
            `${latestRecommendation.indiaOutlook}\nActions: ${(latestRecommendation.indiaActions || []).join(' | ')}`,
          ),
        ],
        [
          'United States Markets',
          pdfSafeText(
            `${latestRecommendation.usOutlook}\nActions: ${(latestRecommendation.usActions || []).join(' | ')}`,
          ),
        ],
        [
          'Global Markets',
          pdfSafeText(
            `${latestRecommendation.globalOutlook}\nActions: ${(latestRecommendation.globalActions || []).join(' | ')}`,
          ),
        ],
      ],
      theme: 'grid',
      headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 8 },
      bodyStyles: { fontSize: 7.6, textColor: [15, 23, 42] },
      columnStyles: {
        0: { fontStyle: 'bold', cellWidth: 44 },
      },
      margin: { left: 14, right: 14 },
    });

    if (
      latestRecommendation.holdingAnalyses &&
      latestRecommendation.holdingAnalyses.length > 0
    ) {
      const recRows = latestRecommendation.holdingAnalyses.map((item) => [
        pdfSafeText(`${item.name} (${item.symbol})`),
        pdfSafeText(item.ownerRelation || 'Self'),
        pdfSafeText(item.verdict.replace('_', ' ')),
        pdfSafeText(item.portfolioRole),
        pdfSafeText(item.analysis),
        pdfSafeText(`${item.recommendedAction}\nSIP: ${item.sipGuidance}`),
      ]);

      autoTable(doc, {
        startY: getFinalY(doc, y + 40) + 6,
        head: [['Investment', 'Owner', 'Verdict', 'Role', 'Analysis & Life-Stage Fit', 'Action & SIP Guidance']],
        body: recRows,
        theme: 'grid',
        headStyles: { fillColor: [30, 41, 59], textColor: 255, fontSize: 7.8 },
        bodyStyles: { fontSize: 7.3, textColor: [15, 23, 42] },
        columnStyles: {
          0: { cellWidth: 42 },
          1: { cellWidth: 18 },
          2: { cellWidth: 26, fontStyle: 'bold' },
          3: { cellWidth: 28 },
          4: { cellWidth: 82 },
          5: { cellWidth: 73 },
        },
        margin: { left: 14, right: 14 },
      });
    }
  }

  // 6. Recent Statement Imports Log
  if (statementImports.length > 0) {
    y = getFinalY(doc, y + 20) + 8;
    if (y > 175) {
      doc.addPage();
      y = 16;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`Recent Statement Imports (${statementImports.length})`, 14, y);

    autoTable(doc, {
      startY: y + 3,
      head: [['File Name', 'Institution / Broker', 'Statement Date', 'Items Applied']],
      body: statementImports.slice(0, 10).map((imp) => [
        pdfSafeText(imp.fileName),
        pdfSafeText(imp.brokerOrInstitution),
        pdfSafeText(imp.statementDate),
        String(imp.itemsCount),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59], textColor: 255, fontSize: 7.8 },
      bodyStyles: { fontSize: 7.6, textColor: [15, 23, 42] },
      columnStyles: { 3: { halign: 'right' } },
      margin: { left: 14, right: 14 },
    });
  }

  // Page numbers on every page
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `ArthaLedger Portfolio Report - Generated ${today}`,
      14,
      202,
    );
    doc.text(`Page ${i} of ${totalPages}`, 283, 202, { align: 'right' });
  }

  const fileName = `ArthaLedger-Portfolio-${today}.pdf`;
  doc.save(fileName);
  return fileName;
}
