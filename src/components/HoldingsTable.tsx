import React, { useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Pencil, Search, Trash2 } from 'lucide-react';
import {
  ASSET_CLASS_META,
  OWNER_RELATIONS,
  convertCurrency,
  formatMoney,
  formatPct,
  formatSignedMoney,
} from '../lib/portfolioUtils';
import type { CurrencyCode, Geography, Holding, OwnerRelation } from '../types/portfolio';

type FilterGroup = 'ALL' | 'STOCKS' | 'RETIREMENT' | 'BONDS' | 'REAL_ASSETS' | 'FUNDS';

interface HoldingsTableProps {
  holdings: Holding[];
  baseCurrency: CurrencyCode;
  usdToInr: number;
  onEdit: (holding: Holding) => void;
  onDelete: (holdingId: string) => void;
  onLogSip: (holding: Holding) => void;
  onUpdateRelation: (holdingId: string, relation: OwnerRelation, holderName?: string) => void;
  onAddNew: () => void;
}

const FILTER_TABS: Array<{ id: FilterGroup; label: string }> = [
  { id: 'ALL', label: 'All Assets' },
  { id: 'STOCKS', label: 'Stocks' },
  { id: 'RETIREMENT', label: 'NPS & EPF' },
  { id: 'BONDS', label: 'Bonds' },
  { id: 'REAL_ASSETS', label: 'REIT & InvIT' },
  { id: 'FUNDS', label: 'Mutual Funds' },
];

export const HoldingsTable: React.FC<HoldingsTableProps> = ({
  holdings,
  baseCurrency,
  usdToInr,
  onEdit,
  onDelete,
  onLogSip,
  onUpdateRelation,
  onAddNew,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<FilterGroup>('ALL');
  const [geoFilter, setGeoFilter] = useState<'ALL' | Geography>('ALL');
  const [relationFilter, setRelationFilter] = useState<'ALL' | OwnerRelation>('ALL');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const filteredHoldings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return holdings
      .filter((h) => {
        const rel = h.ownerRelation || 'Self';
        if (geoFilter !== 'ALL' && h.geography !== geoFilter) return false;
        if (relationFilter !== 'ALL' && rel !== relationFilter) return false;
        if (groupFilter === 'STOCKS' && !['IN_EQUITY', 'US_EQUITY', 'GLOBAL_EQUITY'].includes(h.assetClass))
          return false;
        if (groupFilter === 'RETIREMENT' && !['NPS', 'EPF'].includes(h.assetClass)) return false;
        if (groupFilter === 'BONDS' && !['BOND', 'OTHER'].includes(h.assetClass)) return false;
        if (groupFilter === 'REAL_ASSETS' && !['REIT', 'INVIT'].includes(h.assetClass)) return false;
        if (groupFilter === 'FUNDS' && h.assetClass !== 'MUTUAL_FUND') return false;
        if (q) {
          const hay = `${h.name} ${h.symbol} ${h.exchange} ${rel} ${h.holderName || ''} ${h.notes}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const valA = convertCurrency(a.quantity * a.currentPrice, a.currency, baseCurrency, usdToInr);
        const valB = convertCurrency(b.quantity * b.currentPrice, b.currency, baseCurrency, usdToInr);
        return valB - valA;
      });
  }, [holdings, searchQuery, groupFilter, geoFilter, relationFilter, baseCurrency, usdToInr]);

  return (
    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      {/* Toolbar */}
      <div className="p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setGroupFilter(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                groupFilter === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter ticker or asset..."
              className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 w-52"
            />
          </div>

          <select
            value={geoFilter}
            onChange={(e) => setGeoFilter(e.target.value as 'ALL' | Geography)}
            aria-label="Filter by geography"
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-teal-600"
          >
            <option value="ALL">All Markets</option>
            <option value="INDIA">India</option>
            <option value="US">United States</option>
            <option value="GLOBAL">Global</option>
          </select>

          <select
            value={relationFilter}
            onChange={(e) => setRelationFilter(e.target.value as 'ALL' | OwnerRelation)}
            aria-label="Filter by family relation"
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-teal-600"
          >
            <option value="ALL">All Family</option>
            {OWNER_RELATIONS.map((rel) => (
              <option key={rel} value={rel}>
                {rel}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Data Grid */}
      {filteredHoldings.length === 0 ? (
        <div className="py-14 px-6 text-center">
          <p className="text-sm font-medium text-slate-900">
            {holdings.length === 0 ? 'No holdings recorded yet' : 'No holdings match your current filters'}
          </p>
          <p className="text-xs text-slate-500 mt-1 mb-4">
            {holdings.length === 0
              ? 'Add stocks, NPS, EPF, bonds, REITs, or InvITs manually or import a financial statement.'
              : 'Adjust the asset class tab, market filter, or search query.'}
          </p>
          {holdings.length === 0 && (
            <button
              type="button"
              onClick={onAddNew}
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors cursor-pointer"
            >
              Add First Asset
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-5">Instrument</th>
                <th className="py-3 px-4">Belongs To</th>
                <th className="py-3 px-4 text-right">Units / Qty</th>
                <th className="py-3 px-4 text-right">Avg Cost</th>
                <th className="py-3 px-4 text-right">Current Price</th>
                <th className="py-3 px-4 text-right">Monthly SIP</th>
                <th className="py-3 px-4 text-right">Day Change</th>
                <th className="py-3 px-4 text-right">Value ({baseCurrency})</th>
                <th className="py-3 px-4 text-right">Total P&amp;L</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredHoldings.map((h) => {
                const meta = ASSET_CLASS_META[h.assetClass];
                const nativeVal = h.quantity * h.currentPrice;
                const nativeCost = h.quantity * h.avgCost;
                const displayVal = convertCurrency(nativeVal, h.currency, baseCurrency, usdToInr);
                const displayCost = convertCurrency(nativeCost, h.currency, baseCurrency, usdToInr);
                const totalPnl = displayVal - displayCost;
                const totalPnlPct = displayCost > 0 ? (totalPnl / displayCost) * 100 : 0;

                const prevClose = h.previousClose || h.currentPrice;
                const dayDeltaNative = (h.currentPrice - prevClose) * h.quantity;
                const dayDeltaDisplay = convertCurrency(dayDeltaNative, h.currency, baseCurrency, usdToInr);
                const dayPct = prevClose > 0 ? ((h.currentPrice - prevClose) / prevClose) * 100 : 0;

                const isDayPositive = dayDeltaDisplay >= 0;
                const isTotalPositive = totalPnl >= 0;

                return (
                  <tr key={h.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3.5 px-5 min-w-[230px]">
                      <div className="font-medium text-slate-900 truncate max-w-[280px]">
                        {h.name}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-slate-700">{h.symbol}</span>
                        <span aria-hidden="true">·</span>
                        <span>{meta?.shortLabel || h.assetClass}</span>
                        <span aria-hidden="true">·</span>
                        <span>{h.exchange || h.geography}</span>
                        {h.couponRate > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums text-slate-600">
                              {h.couponRate.toFixed(2)}% yield
                            </span>
                          </>
                        )}
                      </div>
                    </td>

                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <select
                        value={h.ownerRelation || 'Self'}
                        onChange={(e) =>
                          onUpdateRelation(h.id, e.target.value as OwnerRelation, h.holderName || '')
                        }
                        aria-label={`Assign relation for ${h.name}`}
                        className="px-2 py-1 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-700 focus:outline-none focus:border-teal-600 cursor-pointer"
                      >
                        {OWNER_RELATIONS.map((rel) => (
                          <option key={rel} value={rel}>
                            {rel}
                          </option>
                        ))}
                      </select>
                      {h.holderName && (
                        <div className="text-[11px] text-slate-500 mt-1 truncate max-w-[120px]">
                          {h.holderName}
                        </div>
                      )}
                    </td>

                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {h.quantity.toLocaleString('en-IN', { maximumFractionDigits: 4 })}
                    </td>

                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-600">
                      {formatMoney(h.avgCost, h.currency)}
                    </td>

                    <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                      <div className="text-slate-900 font-medium">
                        {formatMoney(h.currentPrice, h.currency)}
                      </div>
                      <div className="text-[11px] text-slate-400">{h.lastPriceDate}</div>
                    </td>

                    <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                      {(h.sipAmount ?? 0) > 0 ? (
                        <div>
                          <div className="text-slate-900 font-medium">
                            {formatMoney(h.sipAmount ?? 0, h.currency)}/mo
                          </div>
                          {(h.sipDay ?? 0) > 0 && (
                            <div className="text-[11px] text-slate-400">Day {h.sipDay}</div>
                          )}
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onEdit(h)}
                          className="text-xs text-teal-700 hover:underline cursor-pointer"
                        >
                          + Set SIP
                        </button>
                      )}
                    </td>

                    <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                      <div
                        className={`inline-flex items-center justify-end gap-0.5 font-medium ${
                          isDayPositive ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {isDayPositive ? (
                          <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <ArrowDownRight className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>{formatPct(dayPct)}</span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {formatSignedMoney(dayDeltaDisplay, baseCurrency)}
                      </div>
                    </td>

                    <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                      <div className="font-semibold text-slate-900">
                        {formatMoney(displayVal, baseCurrency)}
                      </div>
                      {h.currency !== baseCurrency && (
                        <div className="text-[11px] text-slate-400">
                          {formatMoney(nativeVal, h.currency)}
                        </div>
                      )}
                    </td>

                    <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                      <div
                        className={`font-medium ${
                          isTotalPositive ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {formatSignedMoney(totalPnl, baseCurrency)}
                      </div>
                      <div
                        className={`text-[11px] ${
                          isTotalPositive ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      >
                        {formatPct(totalPnlPct)}
                      </div>
                    </td>

                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      {confirmDeleteId === h.id ? (
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              onDelete(h.id);
                              setConfirmDeleteId(null);
                            }}
                            className="px-2 py-1 text-xs font-medium text-white bg-rose-600 rounded hover:bg-rose-700 cursor-pointer"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1.5">
                          {(h.sipAmount ?? 0) > 0 && (
                            <button
                              type="button"
                              onClick={() => onLogSip(h)}
                              title={`Record 1 SIP installment of ${formatMoney(h.sipAmount ?? 0, h.currency)}`}
                              className="px-2 py-1 text-[11px] font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                            >
                              +1 SIP
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onEdit(h)}
                            title="Edit holding"
                            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(h.id)}
                            title="Delete holding"
                            className="p-1.5 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
