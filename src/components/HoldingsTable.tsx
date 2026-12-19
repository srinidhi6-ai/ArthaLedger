import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowDownRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  Check,
  Pencil,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Star,
  Trash2,
} from 'lucide-react';
import {
  ASSET_CLASS_META,
  OWNER_RELATIONS,
  convertCurrency,
  formatMoney,
  formatPct,
  formatSignedMoney,
} from '../lib/portfolioUtils';
import type {
  AssetClass,
  CurrencyCode,
  Geography,
  Holding,
  HoldingPulseStatus,
  HoldingUpdatesResponse,
  OwnerRelation,
} from '../types/portfolio';
import { HoldingUpdatesModal } from './HoldingUpdatesModal';

type FilterGroup = 'ALL' | 'STOCKS' | 'RETIREMENT' | 'BONDS' | 'REAL_ASSETS' | 'FUNDS';

const ASSET_TYPE_OPTIONS: AssetClass[] = [
  'IN_EQUITY',
  'US_EQUITY',
  'GLOBAL_EQUITY',
  'MUTUAL_FUND',
  'NPS',
  'EPF',
  'BOND',
  'REIT',
  'INVIT',
  'OTHER',
];

type ColumnId =
  | 'instrument'
  | 'relation'
  | 'quantity'
  | 'avgCost'
  | 'currentPrice'
  | 'sip'
  | 'dividendCutoffDate'
  | 'dividendValue'
  | 'dayChange'
  | 'value'
  | 'totalPnl'
  | 'investedCost'
  | 'yield'
  | 'geography'
  | 'maturityDate'
  | 'source'
  | 'notes';

interface ColumnPref {
  id: ColumnId;
  visible: boolean;
}

interface ColumnDef {
  id: ColumnId;
  label: string;
  defaultVisible: boolean;
  align: 'left' | 'right';
}

const COLUMNS_STORAGE_KEY = 'arthaledger_holdings_table_cols_v1';

const COLUMN_DEFS: ColumnDef[] = [
  { id: 'instrument', label: 'Instrument', defaultVisible: true, align: 'left' },
  { id: 'relation', label: 'Belongs To', defaultVisible: true, align: 'left' },
  { id: 'quantity', label: 'Units / Qty', defaultVisible: true, align: 'right' },
  { id: 'avgCost', label: 'Avg Cost', defaultVisible: true, align: 'right' },
  { id: 'currentPrice', label: 'Current Price', defaultVisible: true, align: 'right' },
  { id: 'sip', label: 'Monthly SIP', defaultVisible: true, align: 'right' },
  { id: 'dividendCutoffDate', label: 'Div Cutoff Date', defaultVisible: true, align: 'right' },
  { id: 'dividendValue', label: 'Dividend Value', defaultVisible: true, align: 'right' },
  { id: 'dayChange', label: 'Day Change', defaultVisible: true, align: 'right' },
  { id: 'value', label: 'Value', defaultVisible: true, align: 'right' },
  { id: 'totalPnl', label: 'Total P&L', defaultVisible: true, align: 'right' },
  { id: 'investedCost', label: 'Invested Cost', defaultVisible: false, align: 'right' },
  { id: 'yield', label: 'Yield / Coupon', defaultVisible: false, align: 'right' },
  { id: 'geography', label: 'Market & Currency', defaultVisible: false, align: 'left' },
  { id: 'maturityDate', label: 'Maturity Date', defaultVisible: false, align: 'right' },
  { id: 'source', label: 'Source', defaultVisible: false, align: 'left' },
  { id: 'notes', label: 'Notes', defaultVisible: false, align: 'left' },
];

const COLUMN_DEF_MAP: Record<ColumnId, ColumnDef> = COLUMN_DEFS.reduce(
  (acc, def) => {
    acc[def.id] = def;
    return acc;
  },
  {} as Record<ColumnId, ColumnDef>
);

const getDefaultColumns = (): ColumnPref[] =>
  COLUMN_DEFS.map((col) => ({ id: col.id, visible: col.defaultVisible }));

const loadSavedColumns = (): ColumnPref[] => {
  try {
    const raw = window.localStorage.getItem(COLUMNS_STORAGE_KEY);
    if (!raw) return getDefaultColumns();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return getDefaultColumns();

    const seen = new Set<ColumnId>();
    const valid: ColumnPref[] = [];

    for (const item of parsed) {
      if (
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        item.id in COLUMN_DEF_MAP &&
        !seen.has(item.id as ColumnId)
      ) {
        const colId = item.id as ColumnId;
        seen.add(colId);
        valid.push({
          id: colId,
          visible: Boolean(item.visible),
        });
      }
    }

    for (const def of COLUMN_DEFS) {
      if (!seen.has(def.id)) {
        valid.push({ id: def.id, visible: def.defaultVisible });
      }
    }

    if (!valid.some((c) => c.visible)) {
      return getDefaultColumns();
    }

    return valid;
  } catch {
    return getDefaultColumns();
  }
};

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

const SOURCE_LABELS: Record<Holding['source'], string> = {
  MANUAL: 'Manual Entry',
  STATEMENT: 'Statement Import',
  DAILY_SYNC: 'Daily Sync',
};

type SortDirection = 'asc' | 'desc';

interface SortPref {
  column: ColumnId;
  direction: SortDirection;
}

const SORT_STORAGE_KEY = 'arthaledger_holdings_sort_v1';

const NUMERIC_COLUMNS = new Set<ColumnId>([
  'quantity',
  'avgCost',
  'currentPrice',
  'sip',
  'dividendValue',
  'dayChange',
  'value',
  'totalPnl',
  'investedCost',
  'yield',
]);

const DEFAULT_SORT: SortPref = { column: 'value', direction: 'desc' };

const loadSavedSort = (): SortPref => {
  try {
    const raw = window.localStorage.getItem(SORT_STORAGE_KEY);
    if (!raw) return DEFAULT_SORT;
    const parsed = JSON.parse(raw) as Partial<SortPref>;
    if (
      parsed &&
      typeof parsed.column === 'string' &&
      parsed.column in COLUMN_DEF_MAP &&
      (parsed.direction === 'asc' || parsed.direction === 'desc')
    ) {
      return { column: parsed.column as ColumnId, direction: parsed.direction };
    }
    return DEFAULT_SORT;
  } catch {
    return DEFAULT_SORT;
  }
};

const READ_UPDATES_STORAGE_KEY = 'arthaledger_read_updates_v1';

const loadReadSignatures = (): Record<string, string> => {
  try {
    const raw = window.localStorage.getItem(READ_UPDATES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
};

const getAlertSignature = (h: Holding, pulse?: HoldingPulseStatus): string =>
  `${pulse?.latestHeadline || ''}|${pulse?.latestDate || ''}|${h.dividendCutoffDate || ''}|${h.dividendValue ?? 0}`;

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
  const [assetClassFilter, setAssetClassFilter] = useState<'ALL' | AssetClass>('ALL');
  const [geoFilter, setGeoFilter] = useState<'ALL' | Geography>('ALL');
  const [relationFilter, setRelationFilter] = useState<'ALL' | OwnerRelation>('ALL');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [sortPref, setSortPref] = useState<SortPref>(loadSavedSort);
  const [columns, setColumns] = useState<ColumnPref[]>(loadSavedColumns);
  const [isColMenuOpen, setIsColMenuOpen] = useState(false);
  const colMenuRef = useRef<HTMLDivElement | null>(null);

  const [pulseMap, setPulseMap] = useState<Record<string, HoldingPulseStatus>>({});
  const [readSignatures, setReadSignatures] = useState<Record<string, string>>(loadReadSignatures);
  const [activeUpdateHolding, setActiveUpdateHolding] = useState<Holding | null>(null);
  const [activeUpdatesData, setActiveUpdatesData] = useState<HoldingUpdatesResponse | null>(null);
  const [isLoadingUpdates, setIsLoadingUpdates] = useState(false);
  const [updatesError, setUpdatesError] = useState<string | null>(null);
  const updatesCacheRef = useRef<Record<string, HoldingUpdatesResponse>>({});
  const activeUpdateHoldingIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!activeUpdateHolding || isLoadingUpdates || updatesError) return;
    const pulse = pulseMap[activeUpdateHolding.id];
    if (!pulse?.hasDividendAlert && !pulse?.hasNewsAlert && !activeUpdateHolding.dividendCutoffDate) {
      return;
    }
    const sig = getAlertSignature(activeUpdateHolding, pulse);
    setReadSignatures((prev) => {
      if (prev[activeUpdateHolding.id] === sig) return prev;
      const next = { ...prev, [activeUpdateHolding.id]: sig };
      try {
        window.localStorage.setItem(READ_UPDATES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota or private-mode errors
      }
      return next;
    });
  }, [activeUpdateHolding, isLoadingUpdates, updatesError, pulseMap]);

  useEffect(() => {
    activeUpdateHoldingIdRef.current = activeUpdateHolding?.id ?? null;
  }, [activeUpdateHolding]);

  const pulseSignature = useMemo(
    () =>
      holdings
        .map((h) => `${h.id}:${h.symbol}:${h.dividendCutoffDate || ''}:${h.dividendValue ?? 0}`)
        .join('|'),
    [holdings],
  );

  useEffect(() => {
    if (holdings.length === 0) {
      setPulseMap({});
      return;
    }

    let cancelled = false;
    const fetchPulses = async () => {
      try {
        const resp = await fetch('/api/portfolio/updates-pulse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            holdings: holdings.map((h) => ({
              id: h.id,
              name: h.name,
              symbol: h.symbol,
              assetClass: h.assetClass,
              geography: h.geography,
              dividendCutoffDate: h.dividendCutoffDate || '',
              dividendValue: h.dividendValue ?? 0,
            })),
          }),
        });
        if (!resp.ok || cancelled) return;
        const data = (await resp.json()) as { pulses?: HoldingPulseStatus[] };
        if (cancelled || !Array.isArray(data.pulses)) return;
        const nextMap: Record<string, HoldingPulseStatus> = {};
        for (const p of data.pulses) {
          nextMap[p.holdingId] = p;
        }
        setPulseMap(nextMap);
      } catch {
        // Non-blocking pulse indicator
      }
    };

    void fetchPulses();
    return () => {
      cancelled = true;
    };
  }, [pulseSignature]);

  const handleToggleUpdates = async (h: Holding, forceRefresh = false) => {
    if (!forceRefresh && activeUpdateHolding?.id === h.id) {
      setActiveUpdateHolding(null);
      return;
    }

    setActiveUpdateHolding(h);
    setUpdatesError(null);

    const cached = updatesCacheRef.current[h.id];
    if (cached && !forceRefresh) {
      setActiveUpdatesData(cached);
      setIsLoadingUpdates(false);
      return;
    }

    setActiveUpdatesData(cached || null);
    setIsLoadingUpdates(true);

    try {
      const resp = await fetch('/api/portfolio/holding-updates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          holding: {
            id: h.id,
            name: h.name,
            symbol: h.symbol,
            assetClass: h.assetClass,
            geography: h.geography,
            currency: h.currency,
            exchange: h.exchange,
            quantity: h.quantity,
            avgCost: h.avgCost,
            currentPrice: h.currentPrice,
            couponRate: h.couponRate,
            dividendCutoffDate: h.dividendCutoffDate || '',
            dividendValue: h.dividendValue ?? 0,
            notes: h.notes || '',
          },
        }),
      });
      const payload = (await resp.json()) as HoldingUpdatesResponse & { error?: string };
      if (!resp.ok) {
        throw new Error(payload.error || 'Unable to load dividend announcements and news.');
      }
      updatesCacheRef.current[h.id] = payload;
      if (activeUpdateHoldingIdRef.current === h.id) {
        setActiveUpdatesData(payload);
      }
    } catch (err) {
      if (activeUpdateHoldingIdRef.current === h.id) {
        setUpdatesError(
          err instanceof Error ? err.message : 'Unable to fetch dividend announcements and news.',
        );
      }
    } finally {
      if (activeUpdateHoldingIdRef.current === h.id) {
        setIsLoadingUpdates(false);
      }
    }
  };

  useEffect(() => {
    try {
      window.localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(columns));
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }, [columns]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(sortPref));
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }, [sortPref]);

  const handleSortColumn = (colId: ColumnId) => {
    setSortPref((prev) => {
      if (prev.column === colId) {
        return { column: colId, direction: prev.direction === 'asc' ? 'desc' : 'asc' };
      }
      return {
        column: colId,
        direction: NUMERIC_COLUMNS.has(colId) ? 'desc' : 'asc',
      };
    });
  };

  useEffect(() => {
    if (!isColMenuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (colMenuRef.current && !colMenuRef.current.contains(event.target as Node)) {
        setIsColMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsColMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isColMenuOpen]);

  const visibleColumns = useMemo(
    () => columns.filter((col) => col.visible).map((col) => COLUMN_DEF_MAP[col.id]),
    [columns]
  );

  const visibleCount = visibleColumns.length;

  const toggleColumn = (id: ColumnId) => {
    setColumns((prev) => {
      const target = prev.find((c) => c.id === id);
      if (target?.visible && prev.filter((c) => c.visible).length <= 1) {
        return prev;
      }
      return prev.map((c) => (c.id === id ? { ...c, visible: !c.visible } : c));
    });
  };

  const moveColumn = (index: number, direction: -1 | 1) => {
    setColumns((prev) => {
      const targetIndex = index + direction;
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIndex, 0, moved);
      return next;
    });
  };

  const showAllColumns = () => {
    setColumns((prev) => prev.map((c) => ({ ...c, visible: true })));
  };

  const resetColumns = () => {
    setColumns(getDefaultColumns());
  };

  const filteredHoldings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const dir = sortPref.direction === 'asc' ? 1 : -1;

    const getSortValue = (h: Holding, col: ColumnId): number | string => {
      switch (col) {
        case 'instrument':
          return h.name.toLowerCase();
        case 'relation':
          return (h.ownerRelation || 'Self').toLowerCase();
        case 'quantity':
          return h.quantity;
        case 'avgCost':
          return convertCurrency(h.avgCost, h.currency, baseCurrency, usdToInr);
        case 'currentPrice':
          return convertCurrency(h.currentPrice, h.currency, baseCurrency, usdToInr);
        case 'sip':
          return (h.sipAmount ?? 0) > 0
            ? convertCurrency(h.sipAmount ?? 0, h.currency, baseCurrency, usdToInr)
            : 0;
        case 'dividendCutoffDate':
          return h.dividendCutoffDate || '';
        case 'dividendValue':
          return (h.dividendValue ?? 0) > 0
            ? convertCurrency(h.dividendValue ?? 0, h.currency, baseCurrency, usdToInr)
            : 0;
        case 'dayChange': {
          const prevClose = h.previousClose || h.currentPrice;
          return convertCurrency(
            (h.currentPrice - prevClose) * h.quantity,
            h.currency,
            baseCurrency,
            usdToInr,
          );
        }
        case 'value':
          return convertCurrency(h.quantity * h.currentPrice, h.currency, baseCurrency, usdToInr);
        case 'totalPnl': {
          const val = convertCurrency(h.quantity * h.currentPrice, h.currency, baseCurrency, usdToInr);
          const cost = convertCurrency(h.quantity * h.avgCost, h.currency, baseCurrency, usdToInr);
          return val - cost;
        }
        case 'investedCost':
          return convertCurrency(h.quantity * h.avgCost, h.currency, baseCurrency, usdToInr);
        case 'yield':
          return h.couponRate;
        case 'geography':
          return `${h.geography} ${h.currency}`.toLowerCase();
        case 'maturityDate':
          return h.maturityDate || '';
        case 'source':
          return (SOURCE_LABELS[h.source] || h.source).toLowerCase();
        case 'notes':
          return (h.notes || '').toLowerCase();
      }
    };

    return holdings
      .filter((h) => {
        const rel = h.ownerRelation || 'Self';
        if (geoFilter !== 'ALL' && h.geography !== geoFilter) return false;
        if (relationFilter !== 'ALL' && rel !== relationFilter) return false;
        if (assetClassFilter !== 'ALL') {
          if (h.assetClass !== assetClassFilter) return false;
        } else {
          if (groupFilter === 'STOCKS' && !['IN_EQUITY', 'US_EQUITY', 'GLOBAL_EQUITY'].includes(h.assetClass))
            return false;
          if (groupFilter === 'RETIREMENT' && !['NPS', 'EPF'].includes(h.assetClass)) return false;
          if (groupFilter === 'BONDS' && !['BOND', 'OTHER'].includes(h.assetClass)) return false;
          if (groupFilter === 'REAL_ASSETS' && !['REIT', 'INVIT'].includes(h.assetClass)) return false;
          if (groupFilter === 'FUNDS' && h.assetClass !== 'MUTUAL_FUND') return false;
        }
        if (q) {
          const hay = `${h.name} ${h.symbol} ${h.exchange} ${rel} ${h.holderName || ''} ${h.notes}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const vA = getSortValue(a, sortPref.column);
        const vB = getSortValue(b, sortPref.column);
        if (typeof vA === 'number' && typeof vB === 'number') {
          if (vA !== vB) return (vA - vB) * dir;
        } else {
          const strA = String(vA);
          const strB = String(vB);
          if (!strA && strB) return 1;
          if (strA && !strB) return -1;
          const cmp = strA.localeCompare(strB);
          if (cmp !== 0) return cmp * dir;
        }
        const valA = convertCurrency(a.quantity * a.currentPrice, a.currency, baseCurrency, usdToInr);
        const valB = convertCurrency(b.quantity * b.currentPrice, b.currency, baseCurrency, usdToInr);
        return valB - valA;
      });
  }, [holdings, searchQuery, groupFilter, assetClassFilter, geoFilter, relationFilter, sortPref, baseCurrency, usdToInr]);

  const portfolioTotalValue = useMemo(
    () =>
      holdings.reduce(
        (sum, h) => sum + convertCurrency(h.quantity * h.currentPrice, h.currency, baseCurrency, usdToInr),
        0,
      ),
    [holdings, baseCurrency, usdToInr],
  );

  const filteredTotals = useMemo(() => {
    let value = 0;
    let cost = 0;
    let dayDelta = 0;
    let monthlySip = 0;
    let dividendTotal = 0;
    let annualYieldWeighted = 0;

    for (const h of filteredHoldings) {
      const val = convertCurrency(h.quantity * h.currentPrice, h.currency, baseCurrency, usdToInr);
      const cst = convertCurrency(h.quantity * h.avgCost, h.currency, baseCurrency, usdToInr);
      const prevClose = h.previousClose || h.currentPrice;
      const dDelta = convertCurrency(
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

      value += val;
      cost += cst;
      dayDelta += dDelta;
      monthlySip += sip;
      dividendTotal += div;
      if (h.couponRate > 0) {
        annualYieldWeighted += val * (h.couponRate / 100);
      }
    }

    const pnl = value - cost;
    const pnlPct = cost > 0 ? (pnl / cost) * 100 : 0;
    const prevValue = value - dayDelta;
    const dayPct = prevValue > 0 ? (dayDelta / prevValue) * 100 : 0;
    const shareOfPortfolioPct = portfolioTotalValue > 0 ? (value / portfolioTotalValue) * 100 : 0;
    const weightedYieldPct = value > 0 ? (annualYieldWeighted / value) * 100 : 0;

    return {
      value,
      cost,
      pnl,
      pnlPct,
      dayDelta,
      dayPct,
      monthlySip,
      dividendTotal,
      shareOfPortfolioPct,
      weightedYieldPct,
    };
  }, [filteredHoldings, portfolioTotalValue, baseCurrency, usdToInr]);

  const hasActiveFilter =
    groupFilter !== 'ALL' ||
    assetClassFilter !== 'ALL' ||
    geoFilter !== 'ALL' ||
    relationFilter !== 'ALL' ||
    searchQuery.trim() !== '';

  const selectionLabel = useMemo(() => {
    const parts: string[] = [];
    if (assetClassFilter !== 'ALL') {
      parts.push(ASSET_CLASS_META[assetClassFilter].label);
    } else {
      const tab = FILTER_TABS.find((t) => t.id === groupFilter);
      parts.push(tab ? tab.label : 'All Assets');
    }
    if (geoFilter !== 'ALL') {
      parts.push(geoFilter === 'INDIA' ? 'India' : geoFilter === 'US' ? 'United States' : 'Global');
    }
    if (relationFilter !== 'ALL') {
      parts.push(relationFilter);
    }
    if (searchQuery.trim()) {
      parts.push(`"${searchQuery.trim()}"`);
    }
    return parts.join(' · ');
  }, [assetClassFilter, groupFilter, geoFilter, relationFilter, searchQuery]);

  const clearAllFilters = () => {
    setGroupFilter('ALL');
    setAssetClassFilter('ALL');
    setGeoFilter('ALL');
    setRelationFilter('ALL');
    setSearchQuery('');
  };

  const renderCell = (colId: ColumnId, h: Holding) => {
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

    switch (colId) {
      case 'instrument': {
        const pulse = pulseMap[h.id];
        const isOpenForRow = activeUpdateHolding?.id === h.id;
        const hasDivAlert = Boolean(pulse?.hasDividendAlert || h.dividendCutoffDate);
        const hasNewsAlert = Boolean(pulse?.hasNewsAlert);
        const hasAnyAlert = hasDivAlert || hasNewsAlert;
        const currentSig = getAlertSignature(h, pulse);
        const hasUnread = hasAnyAlert && !isOpenForRow && readSignatures[h.id] !== currentSig;
        const updateTitle = isOpenForRow
          ? `Close updates for ${h.name}`
          : pulse?.latestHeadline
            ? `${pulse.latestHeadline} — Click to read dividend announcements & top India news`
            : `Click to read dividend announcements & top India news for ${h.name}`;

        return (
          <td key={colId} className="py-3.5 px-4 min-w-[240px]">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() => void handleToggleUpdates(h)}
                title={updateTitle}
                aria-expanded={isOpenForRow}
                className="font-medium text-slate-900 hover:text-teal-800 hover:underline decoration-slate-300 underline-offset-4 truncate max-w-[240px] text-left cursor-pointer"
              >
                {h.name}
              </button>
              {hasUnread && (
                <button
                  type="button"
                  onClick={() => void handleToggleUpdates(h)}
                  title={updateTitle}
                  aria-label={`Unread dividend and India news updates for ${h.name}`}
                  aria-expanded={isOpenForRow}
                  className="inline-flex items-center justify-center p-0.5 rounded hover:bg-amber-50 transition-colors shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-teal-700"
                >
                  <Star
                    className={`w-3.5 h-3.5 ${
                      hasDivAlert
                        ? 'fill-amber-400 text-amber-500'
                        : 'fill-teal-500 text-teal-600'
                    }`}
                  />
                </button>
              )}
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
        );
      }

      case 'relation':
        return (
          <td key={colId} className="py-3.5 px-4 whitespace-nowrap">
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
        );

      case 'quantity':
        return (
          <td key={colId} className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
            {h.quantity.toLocaleString('en-IN', { maximumFractionDigits: 4 })}
          </td>
        );

      case 'avgCost':
        return (
          <td key={colId} className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
            {formatMoney(h.avgCost, h.currency)}
          </td>
        );

      case 'currentPrice':
        return (
          <td key={colId} className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
            <div className="text-slate-900 font-medium">
              {formatMoney(h.currentPrice, h.currency)}
            </div>
            <div className="text-[11px] text-slate-400">{h.lastPriceDate}</div>
          </td>
        );

      case 'sip':
        return (
          <td key={colId} className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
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
        );

      case 'dividendCutoffDate':
        return (
          <td key={colId} className="py-3.5 px-4 text-right font-mono tabular-nums text-xs whitespace-nowrap">
            {h.dividendCutoffDate ? (
              <span className="text-slate-700">{h.dividendCutoffDate}</span>
            ) : (
              <button
                type="button"
                onClick={() => onEdit(h)}
                className="text-xs text-teal-700 hover:underline cursor-pointer"
              >
                + Cutoff
              </button>
            )}
          </td>
        );

      case 'dividendValue':
        return (
          <td key={colId} className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
            {(h.dividendValue ?? 0) > 0 ? (
              <div>
                <div className="text-slate-900 font-medium">
                  {formatMoney(h.dividendValue ?? 0, h.currency)}
                </div>
                {h.currency !== baseCurrency && (
                  <div className="text-[11px] text-slate-400">
                    {formatMoney(
                      convertCurrency(h.dividendValue ?? 0, h.currency, baseCurrency, usdToInr),
                      baseCurrency,
                    )}
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onEdit(h)}
                className="text-xs text-teal-700 hover:underline cursor-pointer"
              >
                + Dividend
              </button>
            )}
          </td>
        );

      case 'dayChange':
        return (
          <td key={colId} className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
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
        );

      case 'value':
        return (
          <td key={colId} className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
            <div className="font-semibold text-slate-900">
              {formatMoney(displayVal, baseCurrency)}
            </div>
            {h.currency !== baseCurrency && (
              <div className="text-[11px] text-slate-400">
                {formatMoney(nativeVal, h.currency)}
              </div>
            )}
          </td>
        );

      case 'totalPnl':
        return (
          <td key={colId} className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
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
        );

      case 'investedCost':
        return (
          <td key={colId} className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
            <div className="text-slate-700 font-medium">
              {formatMoney(displayCost, baseCurrency)}
            </div>
            {h.currency !== baseCurrency && (
              <div className="text-[11px] text-slate-400">
                {formatMoney(nativeCost, h.currency)}
              </div>
            )}
          </td>
        );

      case 'yield':
        return (
          <td key={colId} className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
            {h.couponRate > 0 ? `${h.couponRate.toFixed(2)}%` : '—'}
          </td>
        );

      case 'geography':
        return (
          <td key={colId} className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">
            <span className="font-medium text-slate-800">{h.geography}</span>
            <span aria-hidden="true" className="mx-1.5 text-slate-300">
              ·
            </span>
            <span className="font-mono">{h.currency}</span>
          </td>
        );

      case 'maturityDate':
        return (
          <td key={colId} className="py-3.5 px-4 text-right font-mono tabular-nums text-xs text-slate-600 whitespace-nowrap">
            {h.maturityDate || '—'}
          </td>
        );

      case 'source':
        return (
          <td key={colId} className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">
            {SOURCE_LABELS[h.source] || h.source}
          </td>
        );

      case 'notes':
        return (
          <td key={colId} className="py-3.5 px-4 text-xs text-slate-600 min-w-[180px] max-w-[260px]">
            <div className="truncate" title={h.notes || undefined}>
              {h.notes || '—'}
            </div>
          </td>
        );
    }
  };

  return (
    <section className="bg-white border border-slate-200 rounded-xl overflow-visible">
      {/* Toolbar */}
      <div className="p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setGroupFilter(tab.id);
                setAssetClassFilter('ALL');
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                assetClassFilter === 'ALL' && groupFilter === tab.id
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
            value={assetClassFilter}
            onChange={(e) => {
              const val = e.target.value as 'ALL' | AssetClass;
              setAssetClassFilter(val);
              if (val !== 'ALL') {
                setGroupFilter('ALL');
              }
            }}
            aria-label="Filter by investment type"
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-teal-600"
          >
            <option value="ALL">All Investment Types</option>
            {ASSET_TYPE_OPTIONS.map((ac) => (
              <option key={ac} value={ac}>
                {ASSET_CLASS_META[ac].label}
              </option>
            ))}
          </select>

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

          <select
            value={`${sortPref.column}:${sortPref.direction}`}
            onChange={(e) => {
              const [col, dir] = e.target.value.split(':') as [ColumnId, SortDirection];
              if (col && dir) {
                setSortPref({ column: col, direction: dir });
              }
            }}
            aria-label="Sort holdings"
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-teal-600"
          >
            {!(
              [
                'value:desc',
                'value:asc',
                'instrument:asc',
                'instrument:desc',
                'totalPnl:desc',
                'totalPnl:asc',
                'dayChange:desc',
                'dayChange:asc',
                'investedCost:desc',
                'currentPrice:desc',
                'sip:desc',
                'dividendValue:desc',
                'dividendCutoffDate:asc',
              ].includes(`${sortPref.column}:${sortPref.direction}`)
            ) && (
              <option value={`${sortPref.column}:${sortPref.direction}`}>
                Sort: {COLUMN_DEF_MAP[sortPref.column].label} ({sortPref.direction === 'asc' ? 'Asc' : 'Desc'})
              </option>
            )}
            <option value="value:desc">Sort: Value (High → Low)</option>
            <option value="value:asc">Sort: Value (Low → High)</option>
            <option value="instrument:asc">Sort: Name (A → Z)</option>
            <option value="instrument:desc">Sort: Name (Z → A)</option>
            <option value="totalPnl:desc">Sort: Total P&amp;L (High → Low)</option>
            <option value="totalPnl:asc">Sort: Total P&amp;L (Low → High)</option>
            <option value="dayChange:desc">Sort: Day Change (High → Low)</option>
            <option value="dayChange:asc">Sort: Day Change (Low → High)</option>
            <option value="investedCost:desc">Sort: Invested (High → Low)</option>
            <option value="currentPrice:desc">Sort: Price / NAV (High → Low)</option>
            <option value="sip:desc">Sort: Monthly SIP (High → Low)</option>
            <option value="dividendValue:desc">Sort: Dividend Value (High → Low)</option>
            <option value="dividendCutoffDate:asc">Sort: Div Cutoff Date (Soonest)</option>
          </select>

          {/* Columns Customizer Popover */}
          <div ref={colMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setIsColMenuOpen((open) => !open)}
              aria-expanded={isColMenuOpen}
              aria-haspopup="dialog"
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isColMenuOpen
                  ? 'bg-teal-50 border-teal-600 text-teal-900'
                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-100'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span>Columns</span>
              <span className="font-mono tabular-nums text-[11px] text-slate-500">
                {visibleCount}/{columns.length}
              </span>
            </button>

            {isColMenuOpen && (
              <div
                role="dialog"
                aria-label="Customize table columns"
                className="absolute right-0 mt-2 w-72 bg-white border border-slate-200 rounded-xl shadow-lg z-30 overflow-hidden"
              >
                <div className="px-3.5 py-2.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-slate-900">Customize Columns</div>
                    <div className="text-[11px] text-slate-500">
                      Toggle visibility or reorder columns
                    </div>
                  </div>
                  <span className="text-[11px] font-mono tabular-nums text-slate-500">
                    {visibleCount} active
                  </span>
                </div>

                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                  {columns.map((col, idx) => {
                    const def = COLUMN_DEF_MAP[col.id];
                    const isLastVisible = col.visible && visibleCount <= 1;
                    const label = col.id === 'value' ? `Value (${baseCurrency})` : def.label;

                    return (
                      <div
                        key={col.id}
                        className="px-3.5 py-2 flex items-center justify-between gap-2 hover:bg-slate-50"
                      >
                        <button
                          type="button"
                          onClick={() => toggleColumn(col.id)}
                          disabled={isLastVisible}
                          title={
                            isLastVisible
                              ? 'At least one column must remain visible'
                              : col.visible
                                ? `Hide ${label}`
                                : `Show ${label}`
                          }
                          className={`flex items-center gap-2.5 text-left flex-1 min-w-0 ${
                            isLastVisible ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
                          }`}
                        >
                          <span
                            className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                              col.visible
                                ? 'bg-teal-700 border-teal-700 text-white'
                                : 'bg-white border-slate-300 text-transparent'
                            }`}
                          >
                            <Check className="w-3 h-3" />
                          </span>
                          <span className="text-xs text-slate-800 truncate">{label}</span>
                        </button>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => moveColumn(idx, -1)}
                            disabled={idx === 0}
                            title={`Move ${label} left`}
                            aria-label={`Move ${label} left`}
                            className="p-1 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveColumn(idx, 1)}
                            disabled={idx === columns.length - 1}
                            title={`Move ${label} right`}
                            aria-label={`Move ${label} right`}
                            className="p-1 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="px-3.5 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={showAllColumns}
                    className="text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer whitespace-nowrap"
                  >
                    Show All
                  </button>
                  <button
                    type="button"
                    onClick={resetColumns}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset Default</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Filtered Selection Totals Strip */}
      {holdings.length > 0 && (
        <div className="px-5 py-3 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-slate-600">
            <span className="font-semibold text-slate-900">{selectionLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {filteredHoldings.length} {filteredHoldings.length === 1 ? 'holding' : 'holdings'}
            </span>
            {hasActiveFilter && portfolioTotalValue > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-teal-800 font-medium">
                  {filteredTotals.shareOfPortfolioPct.toFixed(1)}% of portfolio
                </span>
              </>
            )}
            {hasActiveFilter && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="ml-1 text-xs font-medium text-teal-700 hover:text-teal-900 hover:underline cursor-pointer whitespace-nowrap"
              >
                Clear filters
              </button>
            )}
          </div>

          {filteredHoldings.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 font-mono tabular-nums">
              <div className="flex items-center gap-1.5">
                <span className="font-sans text-slate-500">Total Value:</span>
                <span className="font-semibold text-slate-900">
                  {formatMoney(filteredTotals.value, baseCurrency)}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="font-sans text-slate-500">Invested:</span>
                <span className="text-slate-700 font-medium">
                  {formatMoney(filteredTotals.cost, baseCurrency)}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="font-sans text-slate-500">Total P&amp;L:</span>
                <span
                  className={`font-semibold ${
                    filteredTotals.pnl >= 0 ? 'text-emerald-700' : 'text-rose-700'
                  }`}
                >
                  {formatSignedMoney(filteredTotals.pnl, baseCurrency)} (
                  {formatPct(filteredTotals.pnlPct)})
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="font-sans text-slate-500">Day:</span>
                <span
                  className={`font-medium ${
                    filteredTotals.dayDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'
                  }`}
                >
                  {formatSignedMoney(filteredTotals.dayDelta, baseCurrency)} (
                  {formatPct(filteredTotals.dayPct)})
                </span>
              </div>
              {filteredTotals.monthlySip > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="font-sans text-slate-500">SIP:</span>
                  <span className="text-teal-800 font-medium">
                    {formatMoney(filteredTotals.monthlySip, baseCurrency)}/mo
                  </span>
                </div>
              )}
              {filteredTotals.dividendTotal > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="font-sans text-slate-500">Dividends:</span>
                  <span className="text-emerald-800 font-medium">
                    {formatMoney(filteredTotals.dividendTotal, baseCurrency)}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Data Grid */}
      {filteredHoldings.length === 0 ? (
        <div className="py-14 px-6 text-center rounded-b-xl overflow-hidden">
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
        <div className="overflow-x-auto rounded-b-xl">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="py-3 pl-4 pr-3 sticky left-0 z-10 bg-slate-50 border-r border-slate-200 whitespace-nowrap">
                  Actions
                </th>
                {visibleColumns.map((col) => {
                  const isActiveSort = sortPref.column === col.id;
                  const colLabel = col.id === 'value' ? `Value (${baseCurrency})` : col.label;
                  return (
                    <th
                      key={col.id}
                      aria-sort={
                        isActiveSort
                          ? sortPref.direction === 'asc'
                            ? 'ascending'
                            : 'descending'
                          : 'none'
                      }
                      className={`py-3 px-4 whitespace-nowrap ${
                        col.align === 'right' ? 'text-right' : 'text-left'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSortColumn(col.id)}
                        title={`Sort by ${colLabel}`}
                        className={`inline-flex items-center gap-1 font-medium transition-colors cursor-pointer select-none ${
                          col.align === 'right' ? 'flex-row-reverse' : 'flex-row'
                        } ${
                          isActiveSort ? 'text-teal-800' : 'text-slate-500 hover:text-slate-900'
                        }`}
                      >
                        <span>{colLabel}</span>
                        {isActiveSort ? (
                          sortPref.direction === 'asc' ? (
                            <ArrowUp className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                          ) : (
                            <ArrowDown className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                          )
                        ) : (
                          <ArrowUpDown className="w-3 h-3 text-slate-300 group-hover:text-slate-400 shrink-0" />
                        )}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredHoldings.map((h) => (
                <tr key={h.id} className="group hover:bg-slate-50 transition-colors">
                  <td className="py-3.5 pl-4 pr-3 sticky left-0 z-10 bg-white group-hover:bg-slate-50 border-r border-slate-100 whitespace-nowrap">
                    {confirmDeleteId === h.id ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            onDelete(h.id);
                            setConfirmDeleteId(null);
                          }}
                          className="px-2 py-1 text-xs font-medium text-white bg-rose-600 rounded hover:bg-rose-700 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onEdit(h)}
                          title={`Edit ${h.name}`}
                          aria-label={`Edit ${h.name}`}
                          className="p-1.5 text-slate-500 hover:text-teal-700 hover:bg-teal-50 rounded-md transition-colors cursor-pointer shrink-0"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(h.id)}
                          title={`Delete ${h.name}`}
                          aria-label={`Delete ${h.name}`}
                          className="p-1.5 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded-md transition-colors cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                        {(h.sipAmount ?? 0) > 0 && (
                          <button
                            type="button"
                            onClick={() => onLogSip(h)}
                            title={`Record 1 SIP installment of ${formatMoney(h.sipAmount ?? 0, h.currency)}`}
                            className="px-2 py-1 text-[11px] font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            +1 SIP
                          </button>
                        )}
                      </div>
                    )}
                  </td>

                  {visibleColumns.map((col) => renderCell(col.id, h))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-slate-200 bg-slate-50 text-xs font-semibold text-slate-900">
                <td className="py-3 pl-4 pr-3 sticky left-0 z-10 bg-slate-50 border-r border-slate-200 whitespace-nowrap">
                  Total ({filteredHoldings.length})
                </td>
                {visibleColumns.map((col) => {
                  switch (col.id) {
                    case 'instrument':
                      return (
                        <td key={col.id} className="py-3 px-4 whitespace-nowrap text-slate-700">
                          {selectionLabel}
                        </td>
                      );
                    case 'sip':
                      return (
                        <td
                          key={col.id}
                          className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap text-slate-900"
                        >
                          {filteredTotals.monthlySip > 0
                            ? `${formatMoney(filteredTotals.monthlySip, baseCurrency)}/mo`
                            : '—'}
                        </td>
                      );
                    case 'dayChange':
                      return (
                        <td
                          key={col.id}
                          className={`py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap ${
                            filteredTotals.dayDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          <div>{formatSignedMoney(filteredTotals.dayDelta, baseCurrency)}</div>
                          <div className="text-[11px] font-medium">
                            {formatPct(filteredTotals.dayPct)}
                          </div>
                        </td>
                      );
                    case 'value':
                      return (
                        <td
                          key={col.id}
                          className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap text-slate-900"
                        >
                          {formatMoney(filteredTotals.value, baseCurrency)}
                        </td>
                      );
                    case 'totalPnl':
                      return (
                        <td
                          key={col.id}
                          className={`py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap ${
                            filteredTotals.pnl >= 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          <div>{formatSignedMoney(filteredTotals.pnl, baseCurrency)}</div>
                          <div className="text-[11px] font-medium">
                            {formatPct(filteredTotals.pnlPct)}
                          </div>
                        </td>
                      );
                    case 'investedCost':
                      return (
                        <td
                          key={col.id}
                          className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap text-slate-800"
                        >
                          {formatMoney(filteredTotals.cost, baseCurrency)}
                        </td>
                      );
                    case 'yield':
                      return (
                        <td
                          key={col.id}
                          className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap text-slate-700"
                        >
                          {filteredTotals.weightedYieldPct > 0
                            ? `${filteredTotals.weightedYieldPct.toFixed(2)}%`
                            : '—'}
                        </td>
                      );
                    default:
                      return (
                        <td
                          key={col.id}
                          className={`py-3 px-4 text-slate-400 font-normal ${
                            col.align === 'right' ? 'text-right' : 'text-left'
                          }`}
                        >
                          —
                        </td>
                      );
                  }
                })}
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      <HoldingUpdatesModal
        holding={activeUpdateHolding}
        baseCurrency={baseCurrency}
        usdToInr={usdToInr}
        data={activeUpdatesData}
        isLoading={isLoadingUpdates}
        error={updatesError}
        onClose={() => setActiveUpdateHolding(null)}
        onRefresh={() => {
          if (activeUpdateHolding) {
            void handleToggleUpdates(activeUpdateHolding, true);
          }
        }}
        onEditHolding={onEdit}
      />
    </section>
  );
};

