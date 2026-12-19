import type { AssetClass, CurrencyCode, Geography, Holding, OwnerRelation } from '../types/portfolio';

export const OWNER_RELATIONS: OwnerRelation[] = [
  'Self',
  'Spouse',
  'Son',
  'Daughter',
  'Parent',
  'HUF',
  'Joint',
  'Other',
];

export const ASSET_CLASS_META: Record<
  AssetClass,
  {
    label: string;
    shortLabel: string;
    bucket: 'EQUITY' | 'RETIREMENT' | 'FIXED_INCOME' | 'REAL_ASSETS';
    defaultGeography: Geography;
    defaultCurrency: CurrencyCode;
    defaultExchange: string;
  }
> = {
  IN_EQUITY: {
    label: 'Indian Equity',
    shortLabel: 'IN Stock',
    bucket: 'EQUITY',
    defaultGeography: 'INDIA',
    defaultCurrency: 'INR',
    defaultExchange: 'NSE',
  },
  US_EQUITY: {
    label: 'US Equity',
    shortLabel: 'US Stock',
    bucket: 'EQUITY',
    defaultGeography: 'US',
    defaultCurrency: 'USD',
    defaultExchange: 'NASDAQ',
  },
  GLOBAL_EQUITY: {
    label: 'Global Equity',
    shortLabel: 'Global Stock',
    bucket: 'EQUITY',
    defaultGeography: 'GLOBAL',
    defaultCurrency: 'USD',
    defaultExchange: 'NYSE',
  },
  MUTUAL_FUND: {
    label: 'Mutual Fund / ETF',
    shortLabel: 'MF / ETF',
    bucket: 'EQUITY',
    defaultGeography: 'INDIA',
    defaultCurrency: 'INR',
    defaultExchange: 'AMFI',
  },
  NPS: {
    label: 'NPS (Pension)',
    shortLabel: 'NPS',
    bucket: 'RETIREMENT',
    defaultGeography: 'INDIA',
    defaultCurrency: 'INR',
    defaultExchange: 'PFRDA',
  },
  EPF: {
    label: 'EPF / VPF',
    shortLabel: 'EPF',
    bucket: 'RETIREMENT',
    defaultGeography: 'INDIA',
    defaultCurrency: 'INR',
    defaultExchange: 'EPFO',
  },
  BOND: {
    label: 'Bond / SGB / NCD',
    shortLabel: 'Bond',
    bucket: 'FIXED_INCOME',
    defaultGeography: 'INDIA',
    defaultCurrency: 'INR',
    defaultExchange: 'RBI / NSE',
  },
  REIT: {
    label: 'REIT',
    shortLabel: 'REIT',
    bucket: 'REAL_ASSETS',
    defaultGeography: 'INDIA',
    defaultCurrency: 'INR',
    defaultExchange: 'NSE',
  },
  INVIT: {
    label: 'InvIT',
    shortLabel: 'InvIT',
    bucket: 'REAL_ASSETS',
    defaultGeography: 'INDIA',
    defaultCurrency: 'INR',
    defaultExchange: 'NSE',
  },
  OTHER: {
    label: 'Other / Cash / FD',
    shortLabel: 'Other',
    bucket: 'FIXED_INCOME',
    defaultGeography: 'INDIA',
    defaultCurrency: 'INR',
    defaultExchange: 'BANK',
  },
};

export function getTodayDateStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function convertCurrency(
  amount: number,
  from: CurrencyCode,
  to: CurrencyCode,
  usdToInr: number,
): number {
  if (from === to) return amount;
  const rate = usdToInr > 0 ? usdToInr : 85;
  return from === 'USD' && to === 'INR' ? amount * rate : amount / rate;
}

export function formatMoney(amount: number, currency: CurrencyCode, compact = false): string {
  const abs = Math.abs(amount);
  const sign = amount < 0 ? '-' : '';
  if (currency === 'INR') {
    if (compact) {
      if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)} Cr`;
      if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
    }
    return `${sign}₹${abs.toLocaleString('en-IN', {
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

export function formatSignedMoney(amount: number, currency: CurrencyCode): string {
  const prefix = amount > 0 ? '+' : '';
  return `${prefix}${formatMoney(amount, currency)}`;
}

export function formatPct(pct: number): string {
  const prefix = pct > 0 ? '+' : '';
  return `${prefix}${pct.toFixed(2)}%`;
}

export interface PortfolioMetrics {
  totalValueInr: number;
  totalCostInr: number;
  totalValueUsd: number;
  totalCostUsd: number;
  unrealizedPnlInr: number;
  unrealizedPnlPct: number;
  dayChangeInr: number;
  dayChangePct: number;
  indiaValueInr: number;
  usValueInr: number;
  globalValueInr: number;
  equityValueInr: number;
  retirementValueInr: number;
  fixedIncomeValueInr: number;
  realAssetsValueInr: number;
  weightedYieldPct: number;
  totalMonthlySipInr: number;
  totalDividendInr: number;
  relationBreakdown: Array<{
    relation: OwnerRelation;
    valueInr: number;
    sipInr: number;
    count: number;
  }>;
}

export function computePortfolioMetrics(holdings: Holding[], usdToInr: number): PortfolioMetrics {
  const rate = usdToInr > 0 ? usdToInr : 85;
  let totalValueInr = 0;
  let totalCostInr = 0;
  let dayChangeInr = 0;
  let indiaValueInr = 0;
  let usValueInr = 0;
  let globalValueInr = 0;
  let equityValueInr = 0;
  let retirementValueInr = 0;
  let fixedIncomeValueInr = 0;
  let realAssetsValueInr = 0;
  let annualYieldInr = 0;
  let totalMonthlySipInr = 0;
  let totalDividendInr = 0;
  const relationMap = new Map<OwnerRelation, { valueInr: number; sipInr: number; count: number }>();

  for (const h of holdings) {
    const valueNative = h.quantity * h.currentPrice;
    const costNative = h.quantity * h.avgCost;
    const prevValueNative = h.quantity * (h.previousClose || h.currentPrice);
    const valueInr = convertCurrency(valueNative, h.currency, 'INR', rate);
    const costInr = convertCurrency(costNative, h.currency, 'INR', rate);
    const prevInr = convertCurrency(prevValueNative, h.currency, 'INR', rate);
    const sipInr = (h.sipAmount ?? 0) > 0
      ? convertCurrency(h.sipAmount ?? 0, h.currency, 'INR', rate)
      : 0;
    const dividendInr = (h.dividendValue ?? 0) > 0
      ? convertCurrency(h.dividendValue ?? 0, h.currency, 'INR', rate)
      : 0;

    totalValueInr += valueInr;
    totalCostInr += costInr;
    dayChangeInr += valueInr - prevInr;
    totalDividendInr += dividendInr;

    if (h.geography === 'INDIA') indiaValueInr += valueInr;
    else if (h.geography === 'US') usValueInr += valueInr;
    else globalValueInr += valueInr;

    const bucket = ASSET_CLASS_META[h.assetClass]?.bucket ?? 'FIXED_INCOME';
    if (bucket === 'EQUITY') equityValueInr += valueInr;
    else if (bucket === 'RETIREMENT') retirementValueInr += valueInr;
    else if (bucket === 'FIXED_INCOME') fixedIncomeValueInr += valueInr;
    else realAssetsValueInr += valueInr;

    if (h.couponRate > 0) {
      annualYieldInr += valueInr * (h.couponRate / 100);
    }

    totalMonthlySipInr += sipInr;

    const rel: OwnerRelation = h.ownerRelation || 'Self';
    const currRel = relationMap.get(rel) || { valueInr: 0, sipInr: 0, count: 0 };
    currRel.valueInr += valueInr;
    currRel.sipInr += sipInr;
    currRel.count += 1;
    relationMap.set(rel, currRel);
  }

  const unrealizedPnlInr = totalValueInr - totalCostInr;
  const unrealizedPnlPct = totalCostInr > 0 ? (unrealizedPnlInr / totalCostInr) * 100 : 0;
  const prevTotalInr = totalValueInr - dayChangeInr;
  const dayChangePct = prevTotalInr > 0 ? (dayChangeInr / prevTotalInr) * 100 : 0;
  const weightedYieldPct = totalValueInr > 0 ? (annualYieldInr / totalValueInr) * 100 : 0;

  const relationBreakdown = OWNER_RELATIONS
    .filter((rel) => relationMap.has(rel))
    .map((rel) => ({
      relation: rel,
      ...relationMap.get(rel)!,
    }));

  return {
    totalValueInr,
    totalCostInr,
    totalValueUsd: totalValueInr / rate,
    totalCostUsd: totalCostInr / rate,
    unrealizedPnlInr,
    unrealizedPnlPct,
    dayChangeInr,
    dayChangePct,
    indiaValueInr,
    usValueInr,
    globalValueInr,
    equityValueInr,
    retirementValueInr,
    fixedIncomeValueInr,
    realAssetsValueInr,
    weightedYieldPct,
    totalMonthlySipInr,
    totalDividendInr,
    relationBreakdown,
  };
}
