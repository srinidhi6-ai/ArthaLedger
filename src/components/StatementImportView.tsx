import React, { useState } from 'react';
import { CheckCircle2, FileSpreadsheet, FileUp, Loader2, Upload } from 'lucide-react';
import { ASSET_CLASS_META, OWNER_RELATIONS, formatMoney } from '../lib/portfolioUtils';
import type {
  Holding,
  OwnerRelation,
  ParsedStatementItem,
  ParsedStatementResponse,
  StatementImportRecord,
} from '../types/portfolio';

interface StatementImportViewProps {
  holdings: Holding[];
  statementImports: StatementImportRecord[];
  onApplyItems: (
    items: ParsedStatementItem[],
    meta: { fileName: string; brokerOrInstitution: string; statementDate: string },
  ) => Promise<void>;
}

const SAMPLE_STATEMENT_TEXT = `Consolidated Multi-Asset Statement — As of 2026-12-12
Institution: NSDL CAS / EPFO / US Broker Summary
1. Reliance Industries Ltd (NSE: RELIANCE) | Qty: 95 | Avg Cost: INR 1252.00 | Market Price: INR 1324.50
2. Embassy Office Parks REIT (NSE: EMBASSY) | Qty: 500 | Avg Cost: INR 344.00 | Market Price: INR 376.00 | Yield: 6.1%
3. EPF Account UAN 100948271 (EPFO) | Total Contribution: INR 965000.00 | Current Balance: INR 1152400.00 | Interest: 8.25%
4. NPS Tier I HDFC PFM (PFRDA: NPS-T1) | Invested: INR 640000.00 | Valuation: INR 771200.00
5. Microsoft Corp (NASDAQ: MSFT) | Qty: 10 | Avg Cost: USD 410.00 | Current Price: USD 448.50`;

export const StatementImportView: React.FC<StatementImportViewProps> = ({
  holdings,
  statementImports,
  onApplyItems,
}) => {
  const [fileName, setFileName] = useState('');
  const [mimeType, setMimeType] = useState('');
  const [fileBase64, setFileBase64] = useState<string | undefined>(undefined);
  const [textContent, setTextContent] = useState('');
  const [isParsing, setIsParsing] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [applySuccess, setApplySuccess] = useState<string | null>(null);
  const [parsedMeta, setParsedMeta] = useState<{
    brokerOrInstitution: string;
    statementDate: string;
  } | null>(null);
  const [parsedItems, setParsedItems] = useState<ParsedStatementItem[]>([]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError(null);
    setApplySuccess(null);
    setFileName(file.name);

    const isTextLike =
      file.type.startsWith('text/') ||
      file.name.endsWith('.csv') ||
      file.name.endsWith('.txt');

    const reader = new FileReader();
    if (isTextLike) {
      reader.onload = () => {
        setTextContent(String(reader.result || ''));
        setFileBase64(undefined);
        setMimeType('text/plain');
      };
      reader.readAsText(file);
    } else {
      reader.onload = () => {
        const result = String(reader.result || '');
        const commaIdx = result.indexOf(',');
        const base64 = commaIdx !== -1 ? result.slice(commaIdx + 1) : result;
        setFileBase64(base64);
        setMimeType(file.type || 'application/pdf');
      };
      reader.readAsDataURL(file);
    }
  };

  const handleParse = async () => {
    if (!fileBase64 && !textContent.trim()) {
      setParseError('Upload a statement file (PDF, CSV, TXT, PNG/JPG) or paste statement text.');
      return;
    }

    setIsParsing(true);
    setParseError(null);
    setApplySuccess(null);

    try {
      const response = await fetch('/api/portfolio/parse-statement', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: fileName || 'Pasted Statement',
          mimeType: mimeType || 'text/plain',
          fileBase64,
          textContent,
          existingHoldings: holdings.map((h) => ({
            id: h.id,
            name: h.name,
            symbol: h.symbol,
            assetClass: h.assetClass,
            currency: h.currency,
            quantity: h.quantity,
          })),
        }),
      });

      const data = (await response.json()) as ParsedStatementResponse & { error?: string };
      if (!response.ok) {
        throw new Error(data.error || 'Failed to extract holdings from statement.');
      }

      setParsedMeta({
        brokerOrInstitution: data.brokerOrInstitution || 'Financial Institution',
        statementDate: data.statementDate || new Date().toISOString().slice(0, 10),
      });
      setParsedItems(
        (data.items || []).map((item) => ({
          ...item,
          selected: true,
        })),
      );
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Unable to parse statement.');
    } finally {
      setIsParsing(false);
    }
  };

  const toggleItemSelected = (idx: number) => {
    setParsedItems((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, selected: !item.selected } : item)),
    );
  };

  const updateParsedField = (
    idx: number,
    field: 'quantity' | 'avgCost' | 'currentPrice' | 'sipAmount' | 'dividendValue',
    value: string,
  ) => {
    const num = Number(value);
    setParsedItems((prev) =>
      prev.map((item, i) =>
        i === idx ? { ...item, [field]: Number.isFinite(num) && num >= 0 ? num : 0 } : item,
      ),
    );
  };

  const updateParsedCutoffDate = (idx: number, value: string) => {
    setParsedItems((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, dividendCutoffDate: value.trim() } : item)),
    );
  };

  const updateParsedRelation = (idx: number, ownerRelation: OwnerRelation) => {
    setParsedItems((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, ownerRelation } : item)),
    );
  };

  const assignAllRelation = (ownerRelation: OwnerRelation) => {
    setParsedItems((prev) => prev.map((item) => ({ ...item, ownerRelation })));
  };

  const handleApply = async () => {
    const selectedCount = parsedItems.filter((i) => i.selected).length;
    if (selectedCount === 0 || !parsedMeta) return;

    setIsApplying(true);
    setParseError(null);
    try {
      await onApplyItems(parsedItems, {
        fileName: fileName || 'Pasted Statement',
        brokerOrInstitution: parsedMeta.brokerOrInstitution,
        statementDate: parsedMeta.statementDate,
      });
      setApplySuccess(
        `Applied ${selectedCount} holding ${selectedCount === 1 ? 'update' : 'updates'} from ${parsedMeta.brokerOrInstitution}.`,
      );
      setParsedItems([]);
      setParsedMeta(null);
      setFileBase64(undefined);
      setTextContent('');
      setFileName('');
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Failed to apply statement updates.');
    } finally {
      setIsApplying(false);
    }
  };

  const selectedCount = parsedItems.filter((i) => i.selected).length;

  return (
    <div className="space-y-6">
      {/* Statement Upload & Paste Panel */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Import Financial Statement
            </h2>
            <p className="text-sm text-slate-500 mt-1 max-w-2xl">
              Upload NSDL/CDSL CAS PDFs, Zerodha or Groww CSVs, EPFO passbooks, NPS CRA
              statements, US brokerage reports, or paste holdings text directly to automatically
              reconcile your portfolio.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setTextContent(SAMPLE_STATEMENT_TEXT);
              setFileName('Sample_MultiAsset_CAS.txt');
              setFileBase64(undefined);
              setMimeType('text/plain');
              setApplySuccess(null);
              setParseError(null);
            }}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Fill Sample Statement
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* File Dropzone */}
          <div className="lg:col-span-5">
            <label className="flex flex-col items-center justify-center h-48 border border-dashed border-slate-300 rounded-xl bg-slate-50/70 hover:bg-slate-50 hover:border-teal-600 transition-colors cursor-pointer px-4 text-center">
              <Upload className="w-6 h-6 text-slate-500 mb-2.5" />
              <span className="text-sm font-medium text-slate-800">
                {fileName ? fileName : 'Choose PDF, CSV, TXT, or Statement Screenshot'}
              </span>
              <span className="text-xs text-slate-500 mt-1">
                {fileBase64
                  ? 'Document attached and ready to extract'
                  : 'Supports NSDL CAS, broker holdings, EPFO, NPS, REIT/InvIT sheets'}
              </span>
              <input
                type="file"
                accept=".pdf,.csv,.txt,.png,.jpg,.jpeg,.webp"
                onChange={handleFileChange}
                className="hidden"
              />
            </label>
          </div>

          {/* Paste Text Area */}
          <div className="lg:col-span-7 flex flex-col">
            <label className="text-xs font-medium text-slate-700 mb-1.5">
              Or paste statement rows / holdings summary
            </label>
            <textarea
              value={textContent}
              onChange={(e) => setTextContent(e.target.value)}
              rows={7}
              placeholder="Paste holdings from your broker console, CAS PDF text, EPFO passbook, or bond/REIT summary..."
              className="w-full flex-1 px-3.5 py-2.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-700"
            />
          </div>
        </div>

        {parseError && (
          <div className="mt-4 p-3.5 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800">
            {parseError}
          </div>
        )}

        {applySuccess && (
          <div className="mt-4 p-3.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{applySuccess}</span>
          </div>
        )}

        <div className="mt-5 flex items-center justify-end gap-3">
          <button
            type="button"
            disabled={isParsing}
            onClick={handleParse}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {isParsing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Extracting Holdings...</span>
              </>
            ) : (
              <>
                <FileUp className="w-4 h-4" />
                <span>Extract &amp; Preview Updates</span>
              </>
            )}
          </button>
        </div>
      </section>

      {/* Extracted Diff Review Table */}
      {parsedItems.length > 0 && parsedMeta && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Review Extracted Statement Holdings
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {parsedMeta.brokerOrInstitution} · Statement Date {parsedMeta.statementDate} ·{' '}
                {selectedCount} of {parsedItems.length} selected
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <label className="text-xs text-slate-500 whitespace-nowrap">Assign all to:</label>
                <select
                  defaultValue=""
                  onChange={(e) => {
                    if (e.target.value) {
                      assignAllRelation(e.target.value as OwnerRelation);
                    }
                  }}
                  aria-label="Assign all extracted holdings to family relation"
                  className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-teal-600"
                >
                  <option value="" disabled>
                    Select relation...
                  </option>
                  {OWNER_RELATIONS.map((rel) => (
                    <option key={rel} value={rel}>
                      {rel}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={() => {
                  setParsedItems([]);
                  setParsedMeta(null);
                }}
                className="px-3.5 py-2 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Discard
              </button>
              <button
                type="button"
                disabled={isApplying || selectedCount === 0}
                onClick={handleApply}
                className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
              >
                {isApplying ? 'Applying Updates...' : `Apply ${selectedCount} Updates`}
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4 w-10">Use</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Extracted Asset</th>
                  <th className="py-3 px-4">Belongs To</th>
                  <th className="py-3 px-4 text-right">Quantity</th>
                  <th className="py-3 px-4 text-right">Avg Cost</th>
                  <th className="py-3 px-4 text-right">Current Price</th>
                  <th className="py-3 px-4 text-right">Monthly SIP</th>
                  <th className="py-3 px-4">Div Cutoff</th>
                  <th className="py-3 px-4 text-right">Dividend</th>
                  <th className="py-3 px-4 text-right">Total Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {parsedItems.map((item, idx) => {
                  const matched = item.matchedExistingId
                    ? holdings.find((h) => h.id === item.matchedExistingId)
                    : undefined;
                  const meta = ASSET_CLASS_META[item.assetClass];
                  return (
                    <tr
                      key={`${item.symbol}-${idx}`}
                      className={item.selected ? 'bg-white' : 'bg-slate-50/70 opacity-60'}
                    >
                      <td className="py-3 px-4">
                        <input
                          type="checkbox"
                          checked={item.selected}
                          onChange={() => toggleItemSelected(idx)}
                          aria-label={`Include ${item.name}`}
                          className="w-4 h-4 accent-teal-700 cursor-pointer"
                        />
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap text-xs font-medium">
                        {item.action === 'UPDATE' && matched ? (
                          <span className="text-teal-800">
                            Update ({matched.quantity} → {item.quantity})
                          </span>
                        ) : (
                          <span className="text-slate-700">Add New</span>
                        )}
                      </td>
                      <td className="py-3 px-4 min-w-[200px]">
                        <div className="font-medium text-slate-900">{item.name}</div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {item.symbol} · {meta?.shortLabel || item.assetClass} · {item.currency}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <select
                          value={item.ownerRelation || 'Self'}
                          onChange={(e) => updateParsedRelation(idx, e.target.value as OwnerRelation)}
                          aria-label={`Relation for ${item.name}`}
                          className="px-2 py-1 text-xs bg-slate-50 border border-slate-200 rounded text-slate-700 focus:outline-none focus:border-teal-600"
                        >
                          {OWNER_RELATIONS.map((rel) => (
                            <option key={rel} value={rel}>
                              {rel}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <input
                          type="number"
                          step="any"
                          value={item.quantity}
                          onChange={(e) => updateParsedField(idx, 'quantity', e.target.value)}
                          className="w-24 px-2 py-1 text-right text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50"
                        />
                      </td>
                      <td className="py-3 px-4 text-right">
                        <input
                          type="number"
                          step="any"
                          value={item.avgCost}
                          onChange={(e) => updateParsedField(idx, 'avgCost', e.target.value)}
                          className="w-28 px-2 py-1 text-right text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50"
                        />
                      </td>
                      <td className="py-3 px-4 text-right">
                        <input
                          type="number"
                          step="any"
                          value={item.currentPrice}
                          onChange={(e) => updateParsedField(idx, 'currentPrice', e.target.value)}
                          className="w-28 px-2 py-1 text-right text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50"
                        />
                      </td>
                      <td className="py-3 px-4 text-right">
                        <input
                          type="number"
                          step="any"
                          value={item.sipAmount ?? 0}
                          onChange={(e) => updateParsedField(idx, 'sipAmount', e.target.value)}
                          className="w-24 px-2 py-1 text-right text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50"
                        />
                      </td>
                      <td className="py-3 px-4">
                        <input
                          type="date"
                          value={item.dividendCutoffDate || ''}
                          onChange={(e) => updateParsedCutoffDate(idx, e.target.value)}
                          aria-label={`Dividend cutoff date for ${item.name}`}
                          className="w-32 px-2 py-1 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50"
                        />
                      </td>
                      <td className="py-3 px-4 text-right">
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={item.dividendValue ?? 0}
                          onChange={(e) => updateParsedField(idx, 'dividendValue', e.target.value)}
                          aria-label={`Dividend value for ${item.name}`}
                          className="w-24 px-2 py-1 text-right text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50"
                        />
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900">
                        {formatMoney(item.quantity * item.currentPrice, item.currency)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Statement Import Audit History */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center gap-2">
          <FileSpreadsheet className="w-4 h-4 text-slate-500" />
          <h3 className="text-sm font-semibold text-slate-900">Statement Import Log</h3>
        </div>
        {statementImports.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No statements have been applied yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-6">File / Source</th>
                  <th className="py-2.5 px-4">Institution</th>
                  <th className="py-2.5 px-4">Statement Date</th>
                  <th className="py-2.5 px-6 text-right">Holdings Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {statementImports.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-50">
                    <td className="py-3 px-6 font-medium text-slate-900">{rec.fileName}</td>
                    <td className="py-3 px-4 text-slate-600">{rec.brokerOrInstitution}</td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-slate-600">
                      {rec.statementDate}
                    </td>
                    <td className="py-3 px-6 text-right font-mono tabular-nums text-slate-900">
                      {rec.itemsCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
