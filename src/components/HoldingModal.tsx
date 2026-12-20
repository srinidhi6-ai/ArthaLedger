import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { ASSET_CLASS_META, OWNER_RELATIONS, getTodayDateStr } from '../lib/portfolioUtils';
import type {
  AssetClass,
  CurrencyCode,
  Geography,
  Holding,
  HoldingInput,
  OwnerRelation,
} from '../types/portfolio';

interface HoldingModalProps {
  isOpen: boolean;
  editingHolding: Holding | null;
  onClose: () => void;
  onSave: (input: HoldingInput, editingId?: string) => Promise<void>;
}

const ASSET_CLASSES: AssetClass[] = [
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

export const HoldingModal: React.FC<HoldingModalProps> = ({
  isOpen,
  editingHolding,
  onClose,
  onSave,
}) => {
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [assetClass, setAssetClass] = useState<AssetClass>('IN_EQUITY');
  const [geography, setGeography] = useState<Geography>('INDIA');
  const [currency, setCurrency] = useState<CurrencyCode>('INR');
  const [exchange, setExchange] = useState('NSE');
  const [quantity, setQuantity] = useState('1');
  const [avgCost, setAvgCost] = useState('0');
  const [currentPrice, setCurrentPrice] = useState('0');
  const [couponRate, setCouponRate] = useState('0');
  const [sipAmount, setSipAmount] = useState('0');
  const [sipDay, setSipDay] = useState('');
  const [ownerRelation, setOwnerRelation] = useState<OwnerRelation>('Self');
  const [holderName, setHolderName] = useState('');
  const [maturityDate, setMaturityDate] = useState('');
  const [dividendCutoffDate, setDividendCutoffDate] = useState('');
  const [dividendValue, setDividendValue] = useState('0');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (editingHolding) {
      setName(editingHolding.name);
      setSymbol(editingHolding.symbol);
      setAssetClass(editingHolding.assetClass);
      setGeography(editingHolding.geography);
      setCurrency(editingHolding.currency);
      setExchange(editingHolding.exchange);
      setQuantity(String(editingHolding.quantity));
      setAvgCost(String(editingHolding.avgCost));
      setCurrentPrice(String(editingHolding.currentPrice));
      setCouponRate(String(editingHolding.couponRate));
      setSipAmount(String(editingHolding.sipAmount ?? 0));
      setSipDay(editingHolding.sipDay ? String(editingHolding.sipDay) : '');
      setOwnerRelation(editingHolding.ownerRelation || 'Self');
      setHolderName(editingHolding.holderName || '');
      setMaturityDate(editingHolding.maturityDate);
      setDividendCutoffDate(editingHolding.dividendCutoffDate || '');
      setDividendValue(String(editingHolding.dividendValue ?? 0));
      setNotes(editingHolding.notes);
    } else {
      setName('');
      setSymbol('');
      setAssetClass('IN_EQUITY');
      setGeography('INDIA');
      setCurrency('INR');
      setExchange('NSE');
      setQuantity('1');
      setAvgCost('');
      setCurrentPrice('');
      setCouponRate('0');
      setSipAmount('0');
      setSipDay('');
      setOwnerRelation('Self');
      setHolderName('');
      setMaturityDate('');
      setDividendCutoffDate('');
      setDividendValue('0');
      setNotes('');
    }
    setError(null);
  }, [isOpen, editingHolding]);

  if (!isOpen) return null;

  const handleAssetClassChange = (nextClass: AssetClass) => {
    setAssetClass(nextClass);
    if (!editingHolding) {
      const meta = ASSET_CLASS_META[nextClass];
      setGeography(meta.defaultGeography);
      setCurrency(meta.defaultCurrency);
      setExchange(meta.defaultExchange);
      if (nextClass === 'EPF') {
        setQuantity('1');
        setCouponRate('8.25');
      } else if (nextClass === 'NPS') {
        setQuantity('1');
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim() || !symbol.trim()) {
      setError('Asset name and ticker/identifier are required.');
      return;
    }

    const qtyNum = Number(quantity);
    const costNum = Number(avgCost || 0);
    const priceNum = Number(currentPrice || 0);
    const couponNum = Number(couponRate || 0);
    const sipNum = Number(sipAmount || 0);
    const sipDayNum = Number(sipDay || 0);
    const divValNum = Number(dividendValue || 0);

    if (!Number.isFinite(qtyNum) || qtyNum < 0) {
      setError('Quantity must be a valid non-negative number.');
      return;
    }
    if (!Number.isFinite(priceNum) || priceNum < 0) {
      setError('Current price/value must be a valid non-negative number.');
      return;
    }
    if (!Number.isFinite(sipNum) || sipNum < 0) {
      setError('Monthly SIP amount must be a valid non-negative number.');
      return;
    }
    if (!Number.isFinite(divValNum) || divValNum < 0) {
      setError('Dividend value must be a valid non-negative number.');
      return;
    }

    setSubmitting(true);
    try {
      const today = getTodayDateStr();
      await onSave(
        {
          name: name.trim(),
          symbol: symbol.trim().toUpperCase(),
          assetClass,
          geography,
          currency,
          exchange: exchange.trim(),
          quantity: qtyNum,
          avgCost: Number.isFinite(costNum) && costNum >= 0 ? costNum : 0,
          currentPrice: priceNum,
          previousClose:
            editingHolding && Math.abs(priceNum - editingHolding.currentPrice) < 0.0001
              ? editingHolding.previousClose
              : priceNum,
          couponRate: Number.isFinite(couponNum) ? Math.min(100, Math.max(0, couponNum)) : 0,
          sipAmount: Number.isFinite(sipNum) ? Math.max(0, sipNum) : 0,
          sipDay: Number.isFinite(sipDayNum) ? Math.min(31, Math.max(0, Math.round(sipDayNum))) : 0,
          ownerRelation,
          holderName: holderName.trim(),
          maturityDate: maturityDate.trim(),
          dividendCutoffDate: dividendCutoffDate.trim(),
          dividendValue: Number.isFinite(divValNum) ? Math.max(0, divValNum) : 0,
          source: 'MANUAL',
          notes: notes.trim(),
          lastPriceDate: today,
        },
        editingHolding?.id,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save asset.');
    } finally {
      setSubmitting(false);
    }
  };

  const isCorpusAccount = assetClass === 'EPF' || assetClass === 'NPS';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="holding-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl max-h-[92vh] overflow-y-auto shadow-xl">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 id="holding-modal-title" className="text-base font-semibold text-slate-900">
              {editingHolding ? 'Update Holding' : 'Add Portfolio Asset'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Supports Indian &amp; US equities, NPS, EPF, bonds, REITs, InvITs, and mutual funds.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Asset Class
              </label>
              <select
                value={assetClass}
                onChange={(e) => handleAssetClassChange(e.target.value as AssetClass)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              >
                {ASSET_CLASSES.map((ac) => (
                  <option key={ac} value={ac}>
                    {ASSET_CLASS_META[ac].label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Market Geography
              </label>
              <select
                value={geography}
                onChange={(e) => setGeography(e.target.value as Geography)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              >
                <option value="INDIA">India</option>
                <option value="US">United States</option>
                <option value="GLOBAL">Global (Ex-US / International)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Asset Name
              </label>
              <input
                type="text"
                required
                maxLength={160}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  assetClass === 'EPF'
                    ? 'EPF Provident Fund'
                    : assetClass === 'NPS'
                      ? 'HDFC Pension Fund Scheme E - Tier I'
                      : assetClass === 'REIT'
                        ? 'Embassy Office Parks REIT'
                        : 'e.g., Reliance Industries / Apple Inc.'
                }
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Ticker / Symbol
              </label>
              <input
                type="text"
                required
                maxLength={40}
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                placeholder={
                  assetClass === 'EPF'
                    ? 'EPF-UAN'
                    : assetClass === 'NPS'
                      ? 'SM008001 / NPS-T1'
                      : 'RELIANCE / AAPL'
                }
                className="w-full px-3 py-2 text-sm font-mono uppercase border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Currency
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              >
                <option value="INR">INR (₹)</option>
                <option value="USD">USD ($)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Exchange / Custodian
              </label>
              <input
                type="text"
                maxLength={40}
                value={exchange}
                onChange={(e) => setExchange(e.target.value)}
                placeholder="NSE / NASDAQ / EPFO"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Annual Yield / Interest %
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                max="100"
                value={couponRate}
                onChange={(e) => setCouponRate(e.target.value)}
                placeholder="8.25"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                {isCorpusAccount ? 'Units (use 1 for corpus)' : 'Quantity / Units'}
              </label>
              <input
                type="number"
                step="any"
                min="0"
                required
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                {isCorpusAccount ? `Invested Principal (${currency})` : `Avg Buy Price (${currency})`}
              </label>
              <input
                type="number"
                step="any"
                min="0"
                required
                value={avgCost}
                onChange={(e) => setAvgCost(e.target.value)}
                placeholder="0.00"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                {isCorpusAccount ? `Current Balance (${currency})` : `Current Price / NAV (${currency})`}
              </label>
              <input
                type="number"
                step="any"
                min="0"
                required
                value={currentPrice}
                onChange={(e) => setCurrentPrice(e.target.value)}
                placeholder="0.00"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Monthly SIP Amount ({currency})
              </label>
              <input
                type="number"
                step="any"
                min="0"
                value={sipAmount}
                onChange={(e) => setSipAmount(e.target.value)}
                placeholder="0.00"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                SIP Day (1–28, Optional)
              </label>
              <input
                type="number"
                min="1"
                max="31"
                value={sipDay}
                onChange={(e) => setSipDay(e.target.value)}
                placeholder="e.g. 5"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Maturity Date (Optional)
              </label>
              <input
                type="text"
                maxLength={20}
                value={maturityDate}
                onChange={(e) => setMaturityDate(e.target.value)}
                placeholder="YYYY-MM-DD"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Dividend Cutoff Date (Optional)
              </label>
              <input
                type="date"
                maxLength={20}
                value={dividendCutoffDate}
                onChange={(e) => setDividendCutoffDate(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Dividend Value ({currency}, Optional)
              </label>
              <input
                type="number"
                step="any"
                min="0"
                value={dividendValue}
                onChange={(e) => setDividendValue(e.target.value)}
                placeholder="0.00"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Belongs To (Relation)
              </label>
              <select
                value={ownerRelation}
                onChange={(e) => setOwnerRelation(e.target.value as OwnerRelation)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              >
                {OWNER_RELATIONS.map((rel) => (
                  <option key={rel} value={rel}>
                    {rel}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Family Member Name (Optional)
              </label>
              <input
                type="text"
                maxLength={80}
                value={holderName}
                onChange={(e) => setHolderName(e.target.value)}
                placeholder="e.g., Spouse or Son name"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Notes (Optional)
            </label>
            <input
              type="text"
              maxLength={400}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Folio, scheme mix, or payout notes"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
            />
          </div>

          <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {submitting ? 'Saving...' : editingHolding ? 'Save Updates' : 'Add to Portfolio'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
