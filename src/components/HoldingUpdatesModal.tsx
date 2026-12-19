import React, { useEffect } from 'react';
import { CalendarClock, ExternalLink, Newspaper, RefreshCw, X } from 'lucide-react';
import { ASSET_CLASS_META, convertCurrency, formatMoney } from '../lib/portfolioUtils';
import type { CurrencyCode, Holding, HoldingUpdatesResponse } from '../types/portfolio';

interface HoldingUpdatesModalProps {
  holding: Holding | null;
  baseCurrency: CurrencyCode;
  usdToInr: number;
  data: HoldingUpdatesResponse | null;
  isLoading: boolean;
  error: string | null;
  onClose: () => void;
  onRefresh: () => void;
  onEditHolding: (holding: Holding) => void;
}

export const HoldingUpdatesModal: React.FC<HoldingUpdatesModalProps> = ({
  holding,
  baseCurrency,
  usdToInr,
  data,
  isLoading,
  error,
  onClose,
  onRefresh,
  onEditHolding,
}) => {
  useEffect(() => {
    if (!holding) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [holding, onClose]);

  if (!holding) return null;

  const meta = ASSET_CLASS_META[holding.assetClass];
  const currentValNative = holding.quantity * holding.currentPrice;
  const currentValDisplay = convertCurrency(
    currentValNative,
    holding.currency,
    baseCurrency,
    usdToInr,
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="holding-updates-title"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[88vh] bg-white border border-slate-200 rounded-xl shadow-xl flex flex-col overflow-hidden"
      >
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2
              id="holding-updates-title"
              className="text-base font-semibold text-slate-900 truncate"
            >
              {holding.name}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500 font-mono tabular-nums">
              <span className="font-semibold text-slate-700">{holding.symbol}</span>
              <span aria-hidden="true">·</span>
              <span className="font-sans">{meta?.shortLabel || holding.assetClass}</span>
              <span aria-hidden="true">·</span>
              <span className="font-sans">{holding.exchange || holding.geography}</span>
              <span aria-hidden="true">·</span>
              <span className="text-slate-700">
                {formatMoney(holding.currentPrice, holding.currency)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              disabled={isLoading}
              title="Refresh live dividend announcements and news"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>{isLoading ? 'Checking...' : 'Refresh'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close announcements panel"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <X className="w-4 h-4" />
              <span>Close</span>
            </button>
          </div>
        </div>

        {/* Recorded Investment & Dividend Cutoff Bar */}
        <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums text-slate-600">
            <span>
              <span className="font-sans text-slate-500">Holding:</span>{' '}
              <span className="font-semibold text-slate-900">
                {holding.quantity.toLocaleString('en-IN', { maximumFractionDigits: 4 })} units (
                {formatMoney(currentValDisplay, baseCurrency)})
              </span>
            </span>
            <span aria-hidden="true" className="text-slate-300">
              |
            </span>
            <span>
              <span className="font-sans text-slate-500">Your Div Cutoff:</span>{' '}
              <span className="font-medium text-slate-800">
                {holding.dividendCutoffDate || 'Not set'}
              </span>
            </span>
            <span>
              <span className="font-sans text-slate-500">Recorded Div:</span>{' '}
              <span className="font-medium text-slate-800">
                {(holding.dividendValue ?? 0) > 0
                  ? formatMoney(holding.dividendValue ?? 0, holding.currency)
                  : 'None'}
              </span>
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              onClose();
              onEditHolding(holding);
            }}
            className="text-xs font-medium text-teal-700 hover:text-teal-900 hover:underline cursor-pointer whitespace-nowrap"
          >
            Edit Holding
          </button>
        </div>

        {/* Body Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {error && (
            <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800 flex items-center justify-between gap-3">
              <span>{error}</span>
              <button
                type="button"
                onClick={onRefresh}
                className="px-2.5 py-1 font-medium text-rose-900 bg-white border border-rose-200 rounded hover:bg-rose-100 cursor-pointer shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {isLoading ? (
            <div className="space-y-5">
              <div>
                <div className="h-4 w-48 bg-slate-100 rounded animate-pulse mb-3" />
                <div className="space-y-2.5">
                  <div className="h-16 bg-slate-50 border border-slate-100 rounded-lg animate-pulse" />
                  <div className="h-16 bg-slate-50 border border-slate-100 rounded-lg animate-pulse" />
                </div>
              </div>
              <div>
                <div className="h-4 w-56 bg-slate-100 rounded animate-pulse mb-3" />
                <div className="space-y-2.5">
                  <div className="h-20 bg-slate-50 border border-slate-100 rounded-lg animate-pulse" />
                  <div className="h-20 bg-slate-50 border border-slate-100 rounded-lg animate-pulse" />
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Section 1: Dividend & Distribution Announcements */}
              <section>
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <CalendarClock className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Dividend &amp; Distribution Announcements</span>
                  </h3>
                  {data?.fetchedAt && (
                    <span className="text-[11px] font-mono tabular-nums text-slate-400">
                      Checked {new Date(data.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  )}
                </div>

                {!data || data.dividendAnnouncements.length === 0 ? (
                  <div className="py-4 px-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500">
                    No recent Indian dividend or distribution announcements found for this holding.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                    {data.dividendAnnouncements.map((item, idx) => (
                      <div key={`${item.title}-${idx}`} className="p-3.5 bg-white">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div className="font-medium text-sm text-slate-900">{item.title}</div>
                          <span className="font-mono tabular-nums text-xs font-semibold text-amber-800">
                            {item.amountOrRate}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500 font-mono tabular-nums">
                          <span className="font-sans font-medium text-slate-700">{item.status}</span>
                          <span aria-hidden="true">·</span>
                          <span>Cutoff / Ex-Date: {item.cutoffOrExDate}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-sans">{item.sourceName}</span>
                          {item.sourceUrl && (
                            <>
                              <span aria-hidden="true">·</span>
                              <a
                                href={item.sourceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-sans text-teal-700 hover:underline"
                              >
                                <span>Source</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </>
                          )}
                        </div>
                        {item.summary && (
                          <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                            {item.summary}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Section 2: Top 2–3 Announcements & Investment News */}
              <section>
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <Newspaper className="w-4 h-4 text-teal-700 shrink-0" />
                    <span>Top Investment Announcements &amp; News</span>
                  </h3>
                  <span className="text-[11px] text-slate-500">Top 2–3 updates · India sources only</span>
                </div>

                {!data || data.topNews.length === 0 ? (
                  <div className="py-4 px-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500">
                    No recent Indian news announcements found for {holding.name}.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                    {data.topNews.map((news, idx) => (
                      <article key={`${news.title}-${idx}`} className="p-4 bg-white">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mb-1">
                          <span className="font-medium text-teal-800">{news.category}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{news.publishedDate}</span>
                          <span aria-hidden="true">·</span>
                          <span>{news.sourceName}</span>
                        </div>
                        {news.sourceUrl ? (
                          <a
                            href={news.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="group inline-flex items-start gap-1.5 text-sm font-semibold text-slate-900 hover:text-teal-800 transition-colors"
                          >
                            <span>{news.title}</span>
                            <ExternalLink className="w-3.5 h-3.5 mt-0.5 shrink-0 text-slate-400 group-hover:text-teal-700" />
                          </a>
                        ) : (
                          <div className="text-sm font-semibold text-slate-900">{news.title}</div>
                        )}
                        {news.summary && (
                          <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                            {news.summary}
                          </p>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </section>

              {/* Grounded Web Citations */}
              {data && data.sources.length > 0 && (
                <section className="pt-2 border-t border-slate-100">
                  <div className="text-[11px] font-medium text-slate-500 mb-1.5">
                    Verified India Sources
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
                    {data.sources.slice(0, 5).map((src, i) => (
                      <a
                        key={`${src.uri}-${i}`}
                        href={src.uri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-teal-700 hover:underline truncate max-w-[260px]"
                      >
                        <span className="truncate">{src.title}</span>
                        <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                      </a>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
