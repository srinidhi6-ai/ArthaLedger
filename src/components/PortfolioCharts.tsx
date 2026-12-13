import React, { useMemo, useState } from 'react';
import {
  formatMoney,
  formatSignedMoney,
  type PortfolioMetrics,
} from '../lib/portfolioUtils';
import type { CurrencyCode, DailySnapshot } from '../types/portfolio';

interface PortfolioChartsProps {
  snapshots: DailySnapshot[];
  metrics: PortfolioMetrics;
  baseCurrency: CurrencyCode;
  usdToInr: number;
}

export const PortfolioCharts: React.FC<PortfolioChartsProps> = ({
  snapshots,
  metrics,
  baseCurrency,
  usdToInr,
}) => {
  const [allocationView, setAllocationView] = useState<'asset' | 'geography'>('asset');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const chartSeries = useMemo(() => {
    const rate = usdToInr > 0 ? usdToInr : 85;
    if (snapshots.length === 0) {
      const today = new Date().toISOString().slice(0, 10);
      const val = baseCurrency === 'INR' ? metrics.totalValueInr : metrics.totalValueUsd;
      return [{ date: today, value: val, dayChange: baseCurrency === 'INR' ? metrics.dayChangeInr : metrics.dayChangeInr / rate }];
    }
    return snapshots.map((s) => ({
      date: s.date,
      value: baseCurrency === 'INR' ? s.totalValueInr : s.totalValueUsd,
      dayChange: baseCurrency === 'INR' ? s.dayChangeInr : s.dayChangeInr / (s.usdToInr || rate),
    }));
  }, [snapshots, baseCurrency, metrics, usdToInr]);

  const svgGeometry = useMemo(() => {
    const width = 620;
    const height = 210;
    const padX = 16;
    const padY = 20;
    const values = chartSeries.map((p) => p.value);
    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    const range = maxVal - minVal || Math.max(maxVal * 0.05, 1);

    const points = chartSeries.map((pt, i) => {
      const x =
        chartSeries.length === 1
          ? width / 2
          : padX + (i / (chartSeries.length - 1)) * (width - padX * 2);
      const normalizedY = (pt.value - minVal) / range;
      const y = height - padY - normalizedY * (height - padY * 2);
      return { x, y, ...pt };
    });

    const linePath = points
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');

    const areaPath =
      points.length > 1
        ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${height - 4} L ${points[0].x.toFixed(1)} ${height - 4} Z`
        : '';

    return { width, height, points, linePath, areaPath, minVal, maxVal };
  }, [chartSeries]);

  const activePoint =
    hoveredIdx !== null && svgGeometry.points[hoveredIdx]
      ? svgGeometry.points[hoveredIdx]
      : svgGeometry.points[svgGeometry.points.length - 1];

  const totalBase = baseCurrency === 'INR' ? metrics.totalValueInr : metrics.totalValueUsd;
  const divisor = baseCurrency === 'INR' ? 1 : usdToInr > 0 ? usdToInr : 85;

  const allocationRows = useMemo(() => {
    const rows =
      allocationView === 'asset'
        ? [
            { label: 'Equities & Mutual Funds', value: metrics.equityValueInr / divisor, color: 'bg-teal-700' },
            { label: 'Retirement (NPS & EPF)', value: metrics.retirementValueInr / divisor, color: 'bg-slate-800' },
            { label: 'Fixed Income & Bonds', value: metrics.fixedIncomeValueInr / divisor, color: 'bg-amber-600' },
            { label: 'Real Assets (REIT & InvIT)', value: metrics.realAssetsValueInr / divisor, color: 'bg-sky-700' },
          ]
        : [
            { label: 'India Markets', value: metrics.indiaValueInr / divisor, color: 'bg-teal-700' },
            { label: 'United States Markets', value: metrics.usValueInr / divisor, color: 'bg-slate-800' },
            { label: 'Global Markets', value: metrics.globalValueInr / divisor, color: 'bg-sky-700' },
          ];

    return rows.map((r) => ({
      ...r,
      pct: totalBase > 0 ? (r.value / totalBase) * 100 : 0,
    }));
  }, [allocationView, metrics, divisor, totalBase]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Daily Net Worth Chart */}
      <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Daily Portfolio Valuation</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {snapshots.length > 1
                ? `${snapshots.length} daily snapshots tracked`
                : 'Daily snapshot recorded — future daily syncs build your history curve'}
            </p>
          </div>
          {activePoint && (
            <div className="text-right">
              <div className="font-mono tabular-nums text-base font-semibold text-slate-900">
                {formatMoney(activePoint.value, baseCurrency)}
              </div>
              <div className="text-xs text-slate-500 font-mono tabular-nums">
                {activePoint.date} · {formatSignedMoney(activePoint.dayChange, baseCurrency)}
              </div>
            </div>
          )}
        </div>

        <div className="relative w-full overflow-hidden">
          <svg
            viewBox={`0 0 ${svgGeometry.width} ${svgGeometry.height}`}
            className="w-full h-52 select-none"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            <defs>
              <linearGradient id="arthaAreaFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#0f766e" stopOpacity="0.16" />
                <stop offset="100%" stopColor="#0f766e" stopOpacity="0.0" />
              </linearGradient>
            </defs>

            {/* Subtle horizontal reference lines */}
            {[0.25, 0.5, 0.75].map((ratio) => {
              const y = 20 + ratio * (svgGeometry.height - 40);
              return (
                <line
                  key={ratio}
                  x1={16}
                  x2={svgGeometry.width - 16}
                  y1={y}
                  y2={y}
                  stroke="#e2e8f0"
                  strokeDasharray="3 4"
                  strokeWidth={1}
                />
              );
            })}

            {svgGeometry.areaPath && (
              <path d={svgGeometry.areaPath} fill="url(#arthaAreaFill)" />
            )}

            {svgGeometry.points.length > 1 && (
              <path
                d={svgGeometry.linePath}
                fill="none"
                stroke="#0f766e"
                strokeWidth={2.25}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {svgGeometry.points.map((pt, idx) => {
              const isSelected =
                hoveredIdx === idx ||
                (hoveredIdx === null && idx === svgGeometry.points.length - 1);
              return (
                <g key={pt.date}>
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={isSelected ? 5 : 3}
                    fill={isSelected ? '#0f766e' : '#ffffff'}
                    stroke="#0f766e"
                    strokeWidth={2}
                  />
                  <rect
                    x={pt.x - 18}
                    y={0}
                    width={36}
                    height={svgGeometry.height}
                    fill="transparent"
                    className="cursor-crosshair"
                    onMouseEnter={() => setHoveredIdx(idx)}
                  />
                </g>
              );
            })}
          </svg>
        </div>

        <div className="flex items-center justify-between text-xs text-slate-500 font-mono tabular-nums pt-2 border-t border-slate-100">
          <span>{chartSeries[0]?.date}</span>
          <span>Range Low: {formatMoney(svgGeometry.minVal, baseCurrency, true)}</span>
          <span>{chartSeries[chartSeries.length - 1]?.date}</span>
        </div>
      </section>

      {/* Asset & Geography Allocation */}
      <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
        <div>
          <div className="flex items-center justify-between gap-4 mb-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Allocation Mix</h2>
              <p className="text-xs text-slate-500 mt-0.5">Consolidated in {baseCurrency}</p>
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setAllocationView('asset')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  allocationView === 'asset'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Asset Class
              </button>
              <button
                type="button"
                onClick={() => setAllocationView('geography')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  allocationView === 'geography'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Geography
              </button>
            </div>
          </div>

          <div className="space-y-4">
            {allocationRows.map((row) => (
              <div key={row.label} className="space-y-1.5">
                <div className="flex items-center justify-between text-sm">
                  <span className="font-medium text-slate-700">{row.label}</span>
                  <div className="flex items-center gap-3 font-mono tabular-nums">
                    <span className="text-slate-900 font-medium">
                      {formatMoney(row.value, baseCurrency, true)}
                    </span>
                    <span className="text-xs text-slate-500 w-12 text-right">
                      {row.pct.toFixed(1)}%
                    </span>
                  </div>
                </div>
                <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full ${row.color} rounded-full transition-all duration-300`}
                    style={{ width: `${Math.min(100, Math.max(0, row.pct))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
          <span>Weighted Portfolio Yield / Coupon</span>
          <span className="font-mono tabular-nums font-semibold text-slate-900">
            {metrics.weightedYieldPct.toFixed(2)}% p.a.
          </span>
        </div>
      </section>
    </div>
  );
};
