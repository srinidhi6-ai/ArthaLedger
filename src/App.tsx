import React, { useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Compass,
  FileDown,
  FileUp,
  LogOut,
  MessageSquare,
  RefreshCw,
  X,
} from 'lucide-react';
import { AdvisorChatView } from './components/AdvisorChatView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HoldingModal } from './components/HoldingModal';
import { HoldingsTable } from './components/HoldingsTable';
import { PortfolioCharts } from './components/PortfolioCharts';
import { PortfolioPrintModal } from './components/PortfolioPrintModal';
import { RecommendationsView } from './components/RecommendationsView';
import { StatementImportView } from './components/StatementImportView';
import { TopBar, type NavTab } from './components/TopBar';
import { usePortfolio } from './hooks/usePortfolio';
import {
  formatMoney,
  formatPct,
  formatSignedMoney,
} from './lib/portfolioUtils';
import type { Holding, HoldingInput } from './types/portfolio';

function PortfolioWorkspace() {
  const {
    user,
    authReady,
    settings,
    holdings,
    snapshots,
    statementImports,
    recommendations,
    advisorMessages,
    metrics,
    baseCurrency,
    usdToInr,
    dataLoading,
    isSyncingDaily,
    syncMessage,
    syncError,
    isGeneratingInsights,
    isChatResponding,
    chatError,
    isSigningIn,
    authError,
    signInWithGoogle,
    signOutUser,
    updatePreferences,
    updateLifeProfile,
    addHolding,
    updateHolding,
    deleteHolding,
    recordSipInstallment,
    updateHoldingRelation,
    runDailyUpdate,
    applyStatementItems,
    generateMarketRecommendations,
    sendAdvisorMessage,
    applyChatProfileUpdate,
    applyChatRecordCorrections,
    clearAdvisorChat,
    loadSamplePortfolio,
  } = usePortfolio();

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [modalOpen, setModalOpen] = useState(false);
  const [printModalOpen, setPrintModalOpen] = useState(false);
  const [showChartsPanel, setShowChartsPanel] = useState(false);
  const [editingHolding, setEditingHolding] = useState<Holding | null>(null);

  const handleOpenAdd = () => {
    setEditingHolding(null);
    setModalOpen(true);
  };

  const handleOpenEdit = (holding: Holding) => {
    setEditingHolding(holding);
    setModalOpen(true);
  };

  const handleSaveHolding = async (input: HoldingInput, editingId?: string) => {
    if (editingId) {
      await updateHolding(editingId, input);
    } else {
      await addHolding(input);
    }
  };

  const handleRecommendClick = async () => {
    setActiveTab('recommendations');
    await generateMarketRecommendations();
  };

  // Auth Loading State
  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-sm text-slate-500">Loading workspace...</div>
      </div>
    );
  }

  // Signed-out Experience (Full-width structured split)
  if (!user) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <TopBar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          isSignedIn={false}
          onPrimaryAction={() => void signInWithGoogle()}
          primaryActionDisabled={isSigningIn}
          primaryActionLabel={isSigningIn ? 'Signing in...' : 'Sign In'}
        />

        <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-12 lg:py-20 flex items-center">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 w-full items-stretch">
            <div className="lg:col-span-7 flex flex-col justify-center">
              <h1 className="font-display text-4xl lg:text-5xl font-bold tracking-tight text-slate-900 leading-[1.12] max-w-2xl text-balance">
                Unified Daily Tracking for Every Asset Class You Own
              </h1>
              <p className="text-base text-slate-600 mt-5 max-w-xl leading-relaxed">
                Track Indian and US stocks, NPS Tier I/II, EPF, Sovereign Gold Bonds, REITs,
                InvITs, and mutual funds in one consolidated ledger. Automatically sync daily
                prices, reconcile uploaded statements, and receive India, US, and Global market
                recommendations.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={() => void signInWithGoogle()}
                  className="px-6 py-3 text-sm font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  {isSigningIn ? 'Signing in...' : 'Continue with Google'}
                </button>
                <span className="text-xs text-slate-500">
                  Private Firestore persistence · INR &amp; USD conversion
                </span>
              </div>
              {authError && (
                <p role="alert" className="mt-3 text-xs font-medium text-red-700">
                  {authError}
                </p>
              )}
            </div>

            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-8 flex flex-col justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900 mb-1">
                  Supported Instruments &amp; Workflows
                </h2>
                <p className="text-xs text-slate-500 mb-6">
                  Built for multi-currency personal wealth portfolios
                </p>

                <div className="divide-y divide-slate-100 text-sm">
                  {[
                    {
                      title: 'Equities & ETFs',
                      detail: 'NSE, BSE, NASDAQ, NYSE & Global funds',
                    },
                    {
                      title: 'Retirement Accounts',
                      detail: 'NPS Tier I/II & EPFO daily yield accrual',
                    },
                    {
                      title: 'Fixed Income & Real Assets',
                      detail: 'SGBs, G-Secs, NCDs, REITs & InvITs',
                    },
                    {
                      title: 'Automated Statement Parser',
                      detail: 'Import CAS PDFs, broker CSVs & passbooks',
                    },
                    {
                      title: 'Cross-Market Strategy',
                      detail: 'Live grounded India, US & Global insights',
                    },
                  ].map((item) => (
                    <div
                      key={item.title}
                      className="py-3.5 flex items-baseline justify-between gap-4"
                    >
                      <span className="font-medium text-slate-900">{item.title}</span>
                      <span className="text-xs text-slate-500 text-right">{item.detail}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const displayNetWorth =
    baseCurrency === 'INR' ? metrics.totalValueInr : metrics.totalValueUsd;
  const secondaryNetWorth =
    baseCurrency === 'INR' ? metrics.totalValueUsd : metrics.totalValueInr;
  const secondaryCurrency = baseCurrency === 'INR' ? 'USD' : 'INR';

  const divisor = baseCurrency === 'INR' ? 1 : usdToInr > 0 ? usdToInr : 85;
  const displayDayChange = metrics.dayChangeInr / divisor;
  const displayPnl = metrics.unrealizedPnlInr / divisor;
  const displayCost = metrics.totalCostInr / divisor;
  const displayMonthlySip = metrics.totalMonthlySipInr / divisor;

  const isDayPositive = displayDayChange >= 0;
  const isTotalPositive = displayPnl >= 0;

  return (
    <>
      <div className={`min-h-screen bg-slate-50 flex flex-col ${printModalOpen ? 'no-print' : ''}`}>
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        isSignedIn={true}
        onPrimaryAction={handleOpenAdd}
      />

      {/* Workspace Control Toolbar */}
      <div className="bg-white border-b border-slate-200">
        <div className="max-w-[1440px] mx-auto px-6 py-3 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
            <span className="font-medium text-slate-900">
              {user.displayName || user.email}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              USD/INR ₹{usdToInr.toFixed(2)}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              Last Daily Sync: {settings?.lastDailySyncDate || 'Pending'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Base Currency Segmented Switch */}
            <div className="flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200">
              {(['INR', 'USD'] as const).map((curr) => (
                <button
                  key={curr}
                  type="button"
                  onClick={() => void updatePreferences({ baseCurrency: curr })}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    baseCurrency === curr
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {curr}
                </button>
              ))}
            </div>

            {/* Auto Daily Sync Toggle */}
            <button
              type="button"
              onClick={() =>
                void updatePreferences({ autoDailySync: !(settings?.autoDailySync ?? true) })
              }
              className="px-3 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Auto-Track Daily: {settings?.autoDailySync ?? true ? 'On' : 'Off'}
            </button>

            {/* Primary Daily Update Button */}
            <button
              type="button"
              disabled={isSyncingDaily || holdings.length === 0}
              onClick={() => void runDailyUpdate(false)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncingDaily ? 'animate-spin' : ''}`} />
              <span>{isSyncingDaily ? 'Updating...' : 'Update Daily Prices'}</span>
            </button>

            {/* Import Statement Quick Button */}
            <button
              type="button"
              onClick={() => setActiveTab('statements')}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileUp className="w-3.5 h-3.5" />
              <span>Import Statement</span>
            </button>

            {/* Market Recommendations Quick Button */}
            <button
              type="button"
              disabled={isGeneratingInsights}
              onClick={() => void handleRecommendClick()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Compass className="w-3.5 h-3.5" />
              <span>{isGeneratingInsights ? 'Analyzing...' : 'Recommend'}</span>
            </button>

            {/* Gemini Chat LLM Quick Button */}
            <button
              type="button"
              onClick={() => setActiveTab('advisor')}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5 text-teal-700" />
              <span>Gemini Chat</span>
            </button>

            {/* Export Full Investment Report Button */}
            <button
              type="button"
              onClick={() => setPrintModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileDown className="w-3.5 h-3.5 text-teal-700" />
              <span>Export Report</span>
            </button>

            <button
              type="button"
              onClick={() => void signOutUser()}
              title="Sign out"
              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Content Viewport */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-7 space-y-6">
        {/* Sync Feedback Banner */}
        {(syncMessage || syncError) && (
          <div
            className={`px-4 py-3 rounded-xl border text-xs flex items-center justify-between gap-4 ${
              syncError
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-teal-50 border-teal-200 text-teal-900'
            }`}
          >
            <span>{syncError || syncMessage}</span>
          </div>
        )}

        {/* Full-Width 4-Column KPI Strip */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Consolidated Net Worth</div>
            <div className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1.5">
              {formatMoney(displayNetWorth, baseCurrency)}
            </div>
            <div className="font-mono tabular-nums text-xs text-slate-500 mt-1">
              {formatMoney(secondaryNetWorth, secondaryCurrency)} equivalent
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Daily Change</div>
            <div
              className={`font-mono tabular-nums text-2xl font-semibold mt-1.5 flex items-center gap-1 ${
                isDayPositive ? 'text-emerald-700' : 'text-rose-700'
              }`}
            >
              {isDayPositive ? (
                <ArrowUpRight className="w-5 h-5 shrink-0" />
              ) : (
                <ArrowDownRight className="w-5 h-5 shrink-0" />
              )}
              <span>{formatSignedMoney(displayDayChange, baseCurrency)}</span>
            </div>
            <div className="font-mono tabular-nums text-xs text-slate-500 mt-1">
              {formatPct(metrics.dayChangePct)} vs previous close
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Unrealized P&amp;L</div>
            <div
              className={`font-mono tabular-nums text-2xl font-semibold mt-1.5 ${
                isTotalPositive ? 'text-emerald-700' : 'text-rose-700'
              }`}
            >
              {formatSignedMoney(displayPnl, baseCurrency)}
            </div>
            <div className="font-mono tabular-nums text-xs text-slate-500 mt-1">
              {formatPct(metrics.unrealizedPnlPct)} on {formatMoney(displayCost, baseCurrency, true)} cost
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Monthly SIP &amp; Coverage</div>
            <div className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1.5">
              {formatMoney(displayMonthlySip, baseCurrency)}/mo
            </div>
            <div className="font-mono tabular-nums text-xs text-slate-500 mt-1">
              {holdings.length} holdings · {metrics.weightedYieldPct.toFixed(2)}% p.a. yield
              {metrics.totalDividendInr > 0
                ? ` · ${formatMoney(metrics.totalDividendInr / divisor, baseCurrency, true)} div`
                : ''}
            </div>
          </div>
        </section>

        {/* Family Breakdown Summary Strip */}
        {(metrics.relationBreakdown.length > 1 ||
          (metrics.relationBreakdown.length === 1 &&
            metrics.relationBreakdown[0].relation !== 'Self')) && (
          <section className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
            <span className="font-semibold text-slate-700 uppercase tracking-wide text-[11px]">
              Family Breakdown
            </span>
            {metrics.relationBreakdown.map((item) => {
              const displayVal = item.valueInr / divisor;
              const displaySip = item.sipInr / divisor;
              const sharePct =
                metrics.totalValueInr > 0 ? (item.valueInr / metrics.totalValueInr) * 100 : 0;
              return (
                <div
                  key={item.relation}
                  className="flex items-center gap-2 text-slate-600 font-mono tabular-nums"
                >
                  <span className="font-sans font-semibold text-slate-900">{item.relation}</span>
                  <span>{formatMoney(displayVal, baseCurrency, true)}</span>
                  <span className="text-slate-400">({sharePct.toFixed(0)}%)</span>
                  {displaySip > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-teal-700">
                        SIP {formatMoney(displaySip, baseCurrency, true)}/mo
                      </span>
                    </>
                  )}
                </div>
              );
            })}
          </section>
        )}

        {/* Empty State Starter Banner */}
        {!dataLoading && holdings.length === 0 && activeTab !== 'statements' && (
          <section className="bg-white border border-slate-200 rounded-xl p-8 flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Build Your Multi-Asset Portfolio
              </h2>
              <p className="text-sm text-slate-500 mt-1 max-w-2xl">
                Add Indian or US stocks, NPS, EPF, bonds, REITs, or InvITs manually, import a
                financial statement, or load a starter sample portfolio to explore daily tracking.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => void loadSamplePortfolio()}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
              >
                Load Sample Multi-Asset Portfolio
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('statements')}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
              >
                Import Statement
              </button>
              <button
                type="button"
                onClick={handleOpenAdd}
                className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors cursor-pointer"
              >
                Add Asset
              </button>
            </div>
          </section>
        )}

        {/* Loading Skeleton */}
        {dataLoading ? (
          <div className="space-y-4">
            <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />
            <div className="h-80 bg-white border border-slate-200 rounded-xl animate-pulse" />
          </div>
        ) : (
          <>
            {activeTab === 'overview' && (
              <div className="space-y-6">
                {showChartsPanel ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
                        <BarChart3 className="w-4 h-4 text-teal-700 shrink-0" />
                        <span>Daily Valuation Graph &amp; Asset Mix</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowChartsPanel(false)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Close</span>
                      </button>
                    </div>
                    <PortfolioCharts
                      snapshots={snapshots}
                      metrics={metrics}
                      baseCurrency={baseCurrency}
                      usdToInr={usdToInr}
                    />
                  </div>
                ) : (
                  <div className="bg-white border border-slate-200 rounded-xl px-5 py-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 text-xs text-slate-600">
                      <BarChart3 className="w-4 h-4 text-teal-700 shrink-0" />
                      <span className="font-medium text-slate-800">
                        Daily Valuation Graph &amp; Asset Mix
                      </span>
                      <span aria-hidden="true" className="text-slate-300">
                        ·
                      </span>
                      <span>Hidden until opened</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowChartsPanel(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <BarChart3 className="w-3.5 h-3.5" />
                      <span>Show Graph &amp; Asset Mix</span>
                    </button>
                  </div>
                )}

                <HoldingsTable
                  holdings={holdings}
                  baseCurrency={baseCurrency}
                  usdToInr={usdToInr}
                  onEdit={handleOpenEdit}
                  onDelete={(id) => void deleteHolding(id)}
                  onLogSip={(h) => void recordSipInstallment(h)}
                  onUpdateRelation={(id, rel, name) => void updateHoldingRelation(id, rel, name)}
                  onAddNew={handleOpenAdd}
                />
              </div>
            )}

            {activeTab === 'holdings' && (
              <HoldingsTable
                holdings={holdings}
                baseCurrency={baseCurrency}
                usdToInr={usdToInr}
                onEdit={handleOpenEdit}
                onDelete={(id) => void deleteHolding(id)}
                onLogSip={(h) => void recordSipInstallment(h)}
                onUpdateRelation={(id, rel, name) => void updateHoldingRelation(id, rel, name)}
                onAddNew={handleOpenAdd}
              />
            )}

            {activeTab === 'statements' && (
              <StatementImportView
                holdings={holdings}
                statementImports={statementImports}
                onApplyItems={applyStatementItems}
              />
            )}

            {activeTab === 'recommendations' && (
              <RecommendationsView
                recommendations={recommendations}
                holdings={holdings}
                lifeProfile={settings?.lifeProfile}
                baseCurrency={baseCurrency}
                usdToInr={usdToInr}
                isGenerating={isGeneratingInsights}
                error={syncError}
                onSaveLifeProfile={updateLifeProfile}
                onGenerate={generateMarketRecommendations}
              />
            )}

            {activeTab === 'advisor' && (
              <AdvisorChatView
                messages={advisorMessages}
                holdings={holdings}
                lifeProfile={settings?.lifeProfile}
                baseCurrency={baseCurrency}
                monthlySipDisplay={displayMonthlySip}
                isResponding={isChatResponding}
                error={chatError}
                onSendMessage={sendAdvisorMessage}
                onApplyProfileUpdate={applyChatProfileUpdate}
                onApplyRecordCorrections={applyChatRecordCorrections}
                onClearChat={clearAdvisorChat}
              />
            )}
          </>
        )}
      </main>

      <HoldingModal
        isOpen={modalOpen}
        editingHolding={editingHolding}
        onClose={() => setModalOpen(false)}
        onSave={handleSaveHolding}
      />
      </div>

      <PortfolioPrintModal
        isOpen={printModalOpen}
        onClose={() => setPrintModalOpen(false)}
        investorName={user.displayName || ''}
        investorEmail={user.email || ''}
        holdings={holdings}
        snapshots={snapshots}
        metrics={metrics}
        baseCurrency={baseCurrency}
        usdToInr={usdToInr}
        lastDailySyncDate={settings?.lastDailySyncDate || ''}
        lifeProfile={settings?.lifeProfile}
        latestRecommendation={recommendations[0] ?? null}
        statementImports={statementImports}
      />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <PortfolioWorkspace />
    </ErrorBoundary>
  );
}
