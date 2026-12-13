import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  ExternalLink,
  Globe2,
  Loader2,
  Search,
  UserCheck,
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
  EmploymentStability,
  Holding,
  HoldingRecommendation,
  InvestmentVerdict,
  InvestorLifeProfile,
  MaritalStatus,
  MarketRecommendationData,
  RiskAppetite,
} from '../types/portfolio';

interface RecommendationsViewProps {
  recommendations: MarketRecommendationData[];
  holdings: Holding[];
  lifeProfile?: InvestorLifeProfile;
  baseCurrency: CurrencyCode;
  usdToInr: number;
  isGenerating: boolean;
  error?: string | null;
  onSaveLifeProfile: (profile: InvestorLifeProfile) => Promise<void>;
  onGenerate: (profileOverride?: InvestorLifeProfile) => Promise<void>;
}

const DEFAULT_LIFE_PROFILE: InvestorLifeProfile = {
  investorAge: 36,
  retirementTargetAge: 58,
  maritalStatus: 'Married with Kids',
  dependentsCount: 2,
  childrenAges: '',
  riskAppetite: 'Balanced Growth',
  employmentStability: 'Salaried Stable',
  emergencyFundMonths: 6,
  monthlyHouseholdExpense: 100000,
  majorLiabilities: '',
  upcomingGoals: '',
  taxResidencyAndBracket: 'India Resident · 30% bracket',
  familyHealthAndInsurance: '',
};

const MARITAL_OPTIONS: MaritalStatus[] = [
  'Single',
  'Married',
  'Married with Kids',
  'Empty Nester',
  'Retired',
];

const RISK_OPTIONS: RiskAppetite[] = [
  'Conservative',
  'Moderate',
  'Balanced Growth',
  'Aggressive',
];

const EMPLOYMENT_OPTIONS: EmploymentStability[] = [
  'Salaried Stable',
  'Variable / Tech',
  'Business / Self-Employed',
  'Retired',
];

const VERDICT_META: Record<InvestmentVerdict, { label: string; textClass: string }> = {
  STRONG_HOLD: { label: 'Strong Hold', textClass: 'text-emerald-700' },
  ACCUMULATE: { label: 'Accumulate', textClass: 'text-teal-700' },
  HOLD: { label: 'Hold', textClass: 'text-slate-700' },
  TRIM_REBALANCE: { label: 'Trim / Rebalance', textClass: 'text-amber-700' },
  REVIEW_EXIT: { label: 'Review / Exit', textClass: 'text-rose-700' },
};

function parseSourceEntry(entry: string): { title: string; uri: string } {
  const parts = entry.split(' | ');
  if (parts.length >= 2) {
    return { title: parts[0], uri: parts.slice(1).join(' | ') };
  }
  return { title: entry, uri: entry.startsWith('http') ? entry : '' };
}

export const RecommendationsView: React.FC<RecommendationsViewProps> = ({
  recommendations,
  holdings,
  lifeProfile,
  baseCurrency,
  usdToInr,
  isGenerating,
  error,
  onSaveLifeProfile,
  onGenerate,
}) => {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [draftProfile, setDraftProfile] = useState<InvestorLifeProfile>(
    lifeProfile ?? DEFAULT_LIFE_PROFILE,
  );
  const [profileExpanded, setProfileExpanded] = useState(!lifeProfile);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSavedNotice, setProfileSavedNotice] = useState(false);

  const [verdictFilter, setVerdictFilter] = useState<'ALL' | InvestmentVerdict>('ALL');
  const [relationFilter, setRelationFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (lifeProfile) {
      setDraftProfile(lifeProfile);
    }
  }, [lifeProfile]);

  const newestReportId = recommendations[0]?.id;
  useEffect(() => {
    setSelectedIdx(0);
  }, [newestReportId]);

  const activeRec = recommendations[selectedIdx] ?? recommendations[0] ?? null;

  const analysesByHoldingId = useMemo(() => {
    const map = new Map<string, HoldingRecommendation>();
    for (const a of activeRec?.holdingAnalyses ?? []) {
      if (a.holdingId) map.set(a.holdingId, a);
    }
    return map;
  }, [activeRec?.holdingAnalyses]);

  // Combine every current holding (with live valuation & P&L) with its AI review (if generated)
  const unifiedRows = useMemo(() => {
    const rows = holdings
      .map((h) => {
        const analysis = analysesByHoldingId.get(h.id);
        const valDisplay = convertCurrency(
          h.quantity * h.currentPrice,
          h.currency,
          baseCurrency,
          usdToInr,
        );
        const costDisplay = convertCurrency(
          h.quantity * h.avgCost,
          h.currency,
          baseCurrency,
          usdToInr,
        );
        const pnlDisplay = valDisplay - costDisplay;
        const pnlPct = costDisplay > 0 ? (pnlDisplay / costDisplay) * 100 : 0;

        return {
          key: h.id,
          holding: h,
          analysis,
          name: h.name,
          symbol: h.symbol,
          assetClass: h.assetClass,
          ownerRelation: h.ownerRelation || 'Self',
          holderName: h.holderName || '',
          valDisplay,
          costDisplay,
          pnlDisplay,
          pnlPct,
        };
      })
      .sort((a, b) => b.valDisplay - a.valDisplay);

    const q = searchQuery.trim().toLowerCase();
    return rows.filter((row) => {
      if (verdictFilter !== 'ALL') {
        if (!row.analysis || row.analysis.verdict !== verdictFilter) return false;
      }
      if (relationFilter !== 'ALL' && row.ownerRelation !== relationFilter) {
        return false;
      }
      if (q) {
        const hay = `${row.name} ${row.symbol} ${row.ownerRelation} ${row.holderName} ${row.analysis?.portfolioRole || ''} ${row.analysis?.analysis || ''} ${row.analysis?.recommendedAction || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    holdings,
    analysesByHoldingId,
    baseCurrency,
    usdToInr,
    searchQuery,
    verdictFilter,
    relationFilter,
  ]);

  const verdictCounts = useMemo(() => {
    const counts: Record<InvestmentVerdict, number> = {
      STRONG_HOLD: 0,
      ACCUMULATE: 0,
      HOLD: 0,
      TRIM_REBALANCE: 0,
      REVIEW_EXIT: 0,
    };
    for (const item of activeRec?.holdingAnalyses ?? []) {
      if (item.verdict in counts) {
        counts[item.verdict]++;
      }
    }
    return counts;
  }, [activeRec?.holdingAnalyses]);

  const handleSaveProfileOnly = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileSavedNotice(false);
    try {
      await onSaveLifeProfile(draftProfile);
      setProfileSavedNotice(true);
      setTimeout(() => setProfileSavedNotice(false), 3000);
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveAndAnalyze = async () => {
    setSavingProfile(true);
    try {
      await onSaveLifeProfile(draftProfile);
    } finally {
      setSavingProfile(false);
    }
    await onGenerate(draftProfile);
  };

  const hasPerHoldingReviews = (activeRec?.holdingAnalyses?.length ?? 0) > 0;

  return (
    <div className="space-y-6">
      {/* Header Control Strip */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Investment-by-Investment &amp; Global Market Recommendations
          </h2>
          <p className="text-sm text-slate-500 mt-1 max-w-2xl">
            Personalized evaluation of each holding and SIP tailored to your family&apos;s current
            life stage, valuation, liabilities, goals, and live India, US, and Global markets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {recommendations.length > 1 && (
            <select
              value={selectedIdx}
              onChange={(e) => setSelectedIdx(Number(e.target.value))}
              aria-label="Select saved report"
              className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700"
            >
              {recommendations.map((r, i) => (
                <option key={r.id || i} value={i}>
                  Report · {r.generatedDate}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            disabled={isGenerating || savingProfile}
            onClick={() => void handleSaveAndAnalyze()}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isGenerating ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Analyzing {holdings.length} Holdings...</span>
              </>
            ) : (
              <>
                <Compass className="w-4 h-4" />
                <span>
                  {holdings.length > 0
                    ? `Analyze All ${holdings.length} Investments`
                    : 'Recommend Allocation'}
                </span>
              </>
            )}
          </button>
        </div>
      </section>

      {error && (
        <div className="px-4 py-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Investor & Family Life Status Input Section */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-4 border-b border-slate-100">
          <div className="flex items-start gap-3">
            <UserCheck className="w-4 h-4 text-teal-700 mt-0.5 shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Investor &amp; Family Life Status
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {lifeProfile
                  ? `Age ${lifeProfile.investorAge} · Retire ${lifeProfile.retirementTargetAge} · ${lifeProfile.maritalStatus} · ${lifeProfile.riskAppetite} · ${lifeProfile.emergencyFundMonths} mo emergency fund`
                  : 'Provide your age, dependents, emergency cushion, liabilities, and goals to personalize every holding verdict.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setProfileExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>{profileExpanded ? 'Collapse Profile' : 'Edit Life Status'}</span>
            {profileExpanded ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        {profileExpanded && (
          <form onSubmit={handleSaveProfileOnly} className="p-6 space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Investor Age
                </label>
                <input
                  type="number"
                  min={18}
                  max={100}
                  value={draftProfile.investorAge || ''}
                  onChange={(e) =>
                    setDraftProfile((p) => ({ ...p, investorAge: Number(e.target.value) || 0 }))
                  }
                  placeholder="36"
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Target Retirement Age
                </label>
                <input
                  type="number"
                  min={30}
                  max={100}
                  value={draftProfile.retirementTargetAge || ''}
                  onChange={(e) =>
                    setDraftProfile((p) => ({
                      ...p,
                      retirementTargetAge: Number(e.target.value) || 0,
                    }))
                  }
                  placeholder="58"
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Family / Life Stage
                </label>
                <select
                  value={draftProfile.maritalStatus}
                  onChange={(e) =>
                    setDraftProfile((p) => ({
                      ...p,
                      maritalStatus: e.target.value as MaritalStatus,
                    }))
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                >
                  {MARITAL_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Financial Dependents
                </label>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={draftProfile.dependentsCount}
                  onChange={(e) =>
                    setDraftProfile((p) => ({
                      ...p,
                      dependentsCount: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Children Ages / Education Horizon
                </label>
                <input
                  type="text"
                  maxLength={80}
                  value={draftProfile.childrenAges}
                  onChange={(e) =>
                    setDraftProfile((p) => ({ ...p, childrenAges: e.target.value }))
                  }
                  placeholder="e.g., Son 10 yrs, Daughter 6 yrs"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Risk Appetite
                </label>
                <select
                  value={draftProfile.riskAppetite}
                  onChange={(e) =>
                    setDraftProfile((p) => ({
                      ...p,
                      riskAppetite: e.target.value as RiskAppetite,
                    }))
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                >
                  {RISK_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Income / Career Stability
                </label>
                <select
                  value={draftProfile.employmentStability}
                  onChange={(e) =>
                    setDraftProfile((p) => ({
                      ...p,
                      employmentStability: e.target.value as EmploymentStability,
                    }))
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                >
                  {EMPLOYMENT_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Emergency Fund (Months)
                </label>
                <input
                  type="number"
                  min={0}
                  max={120}
                  value={draftProfile.emergencyFundMonths}
                  onChange={(e) =>
                    setDraftProfile((p) => ({
                      ...p,
                      emergencyFundMonths: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Monthly Household Expenses ({baseCurrency})
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={draftProfile.monthlyHouseholdExpense || ''}
                  onChange={(e) =>
                    setDraftProfile((p) => ({
                      ...p,
                      monthlyHouseholdExpense: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  placeholder="100000"
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Tax Residency &amp; Slab
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={draftProfile.taxResidencyAndBracket}
                  onChange={(e) =>
                    setDraftProfile((p) => ({ ...p, taxResidencyAndBracket: e.target.value }))
                  }
                  placeholder="India Resident · 30% / US NRI"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Term &amp; Health Insurance Cover
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={draftProfile.familyHealthAndInsurance}
                  onChange={(e) =>
                    setDraftProfile((p) => ({ ...p, familyHealthAndInsurance: e.target.value }))
                  }
                  placeholder="e.g., Term 2Cr + Family Floater 25L"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Major Loans / Liabilities / EMIs
                </label>
                <input
                  type="text"
                  maxLength={240}
                  value={draftProfile.majorLiabilities}
                  onChange={(e) =>
                    setDraftProfile((p) => ({ ...p, majorLiabilities: e.target.value }))
                  }
                  placeholder="e.g., Home loan ₹40L @ 8.5%, 10 yrs remaining; zero credit card debt"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Key Family Goals &amp; Timelines
                </label>
                <input
                  type="text"
                  maxLength={400}
                  value={draftProfile.upcomingGoals}
                  onChange={(e) =>
                    setDraftProfile((p) => ({ ...p, upcomingGoals: e.target.value }))
                  }
                  placeholder="e.g., Son higher education in 2033, Spouse retirement corpus, Home upgrade in 3 yrs"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700"
                />
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-slate-500">
                {profileSavedNotice ? (
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                    <Check className="w-3.5 h-3.5" />
                    Life status saved to your profile
                  </span>
                ) : (
                  'Saved privately to your account and included in every portfolio analysis.'
                )}
              </span>

              <div className="flex items-center gap-2.5">
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {savingProfile ? 'Saving...' : 'Save Life Status'}
                </button>
                <button
                  type="button"
                  disabled={isGenerating || savingProfile}
                  onClick={() => void handleSaveAndAnalyze()}
                  className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {isGenerating ? 'Analyzing...' : 'Save & Analyze Portfolio'}
                </button>
              </div>
            </div>
          </form>
        )}
      </section>

      {/* Overall Portfolio & Regional Strategy Synthesis */}
      {!activeRec ? (
        <section className="bg-white border border-slate-200 rounded-xl p-8 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-start gap-4">
            <Globe2 className="w-7 h-7 text-slate-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Overall Portfolio &amp; Market Strategy
              </h3>
              <p className="text-sm text-slate-500 mt-1 max-w-2xl">
                {holdings.length > 0
                  ? `Your individual holding valuations are listed below. Click Analyze All ${holdings.length} Investments to generate overall India, US, and Global market guidance plus verdicts for every holding.`
                  : 'Add holdings first and fill in your life status to generate overall and investment-level recommendations.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isGenerating || savingProfile}
            onClick={() => void handleSaveAndAnalyze()}
            className="px-5 py-2.5 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isGenerating ? 'Generating Strategy...' : 'Generate Overall & Item Recommendations'}
          </button>
        </section>
      ) : (
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <h3 className="text-sm font-semibold text-slate-900">
              Overall Portfolio Strategy Synthesis
            </h3>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              Generated {activeRec.generatedDate}
            </span>
          </div>
          {activeRec.lifeContextSnapshot && (
            <p className="text-xs text-slate-500 mb-3">{activeRec.lifeContextSnapshot}</p>
          )}
          <p className="text-sm leading-relaxed text-slate-700">{activeRec.summary}</p>
        </section>
      )}

      {/* Individual Investment Valuation & Recommendations Table (Always visible when holdings exist) */}
      {holdings.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Individual Investment Valuation &amp; Recommendations ({holdings.length})
              </h3>
              {hasPerHoldingReviews ? (
                <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums">
                  <span className="text-teal-700">{verdictCounts.ACCUMULATE} Accumulate</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-700">{verdictCounts.STRONG_HOLD} Strong Hold</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-slate-600">{verdictCounts.HOLD} Hold</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-700">
                    {verdictCounts.TRIM_REBALANCE} Trim / Rebalance
                  </span>
                  {verdictCounts.REVIEW_EXIT > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-rose-700">
                        {verdictCounts.REVIEW_EXIT} Review / Exit
                      </span>
                    </>
                  )}
                </div>
              ) : (
                <p className="text-xs text-slate-500 mt-1">
                  Showing live valuations and unrealized P&amp;L for all {holdings.length} holdings
                  · Click Analyze All {holdings.length} Investments above to populate recommendations.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search holding or action..."
                  className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 w-48"
                />
              </div>

              <select
                value={verdictFilter}
                onChange={(e) => setVerdictFilter(e.target.value as 'ALL' | InvestmentVerdict)}
                aria-label="Filter by recommendation verdict"
                className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-teal-600"
              >
                <option value="ALL">All Verdicts</option>
                <option value="ACCUMULATE">Accumulate</option>
                <option value="STRONG_HOLD">Strong Hold</option>
                <option value="HOLD">Hold</option>
                <option value="TRIM_REBALANCE">Trim / Rebalance</option>
                <option value="REVIEW_EXIT">Review / Exit</option>
              </select>

              <select
                value={relationFilter}
                onChange={(e) => setRelationFilter(e.target.value)}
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

          {unifiedRows.length === 0 ? (
            <div className="py-10 px-6 text-center text-xs text-slate-500">
              No investment reviews match your current filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Investment &amp; Owner</th>
                    <th className="py-3 px-4 text-right">Valuation &amp; P&amp;L ({baseCurrency})</th>
                    <th className="py-3 px-4">Verdict &amp; Role</th>
                    <th className="py-3 px-4">Analysis &amp; Life-Stage Fit</th>
                    <th className="py-3 px-5">SIP &amp; Recommended Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm align-top">
                  {unifiedRows.map((row) => {
                    const h = row.holding;
                    const item = row.analysis;
                    const verdictInfo = item
                      ? VERDICT_META[item.verdict] || VERDICT_META.HOLD
                      : null;
                    const classLabel =
                      ASSET_CLASS_META[row.assetClass as AssetClass]?.shortLabel || row.assetClass;
                    const isPnlPositive = row.pnlDisplay >= 0;

                    return (
                      <tr key={row.key} className="hover:bg-slate-50/60 transition-colors">
                        <td className="py-4 px-5 min-w-[200px] max-w-[250px]">
                          <div className="font-medium text-slate-900">{row.name}</div>
                          <div className="text-xs text-slate-500 mt-1 flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono text-slate-700">{row.symbol}</span>
                            <span aria-hidden="true">·</span>
                            <span>{classLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-slate-700">
                              {row.ownerRelation}
                              {row.holderName ? ` (${row.holderName})` : ''}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-1">
                            {h.quantity.toLocaleString('en-IN', { maximumFractionDigits: 4 })} units @{' '}
                            {formatMoney(h.currentPrice, h.currency)}
                          </div>
                        </td>

                        <td className="py-4 px-4 text-right font-mono tabular-nums whitespace-nowrap min-w-[160px]">
                          <div className="font-semibold text-slate-900">
                            {formatMoney(row.valDisplay, baseCurrency)}
                          </div>
                          <div
                            className={`text-xs mt-0.5 ${
                              isPnlPositive ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            {formatSignedMoney(row.pnlDisplay, baseCurrency)} ({formatPct(row.pnlPct)})
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            Cost {formatMoney(row.costDisplay, baseCurrency, true)}
                          </div>
                        </td>

                        <td className="py-4 px-4 whitespace-nowrap min-w-[150px]">
                          {verdictInfo ? (
                            <>
                              <div className={`text-xs font-semibold ${verdictInfo.textClass}`}>
                                {verdictInfo.label}
                              </div>
                              <div className="text-xs text-slate-500 mt-1 whitespace-normal max-w-[160px]">
                                {item?.portfolioRole}
                              </div>
                            </>
                          ) : (
                            <span className="text-xs text-slate-400">Pending analysis</span>
                          )}
                        </td>

                        <td className="py-4 px-4 min-w-[260px] max-w-[400px]">
                          <p className="text-xs leading-relaxed text-slate-700">
                            {item?.analysis ||
                              'Run Analyze All Investments to review valuation, yield, macro backdrop, and family life-stage fit for this position.'}
                          </p>
                        </td>

                        <td className="py-4 px-5 min-w-[220px] max-w-[320px]">
                          {item ? (
                            <>
                              <div className="text-xs font-medium text-slate-900 leading-relaxed">
                                {item.recommendedAction}
                              </div>
                              <div className="text-xs text-teal-800 mt-1.5">
                                {item.sipGuidance}
                              </div>
                            </>
                          ) : (
                            <div className="text-xs text-slate-500 font-mono tabular-nums">
                              {(h.sipAmount ?? 0) > 0
                                ? `Active SIP ${formatMoney(h.sipAmount ?? 0, h.currency)}/mo`
                                : 'No active SIP'}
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
      )}

      {/* 3-Region Outlook Grid & Sources */}
      {activeRec && (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {[
              {
                title: 'India Markets',
                subtitle: 'Nifty / RBI Rates / REITs & InvITs / NPS & EPF',
                outlook: activeRec.indiaOutlook,
                actions: activeRec.indiaActions,
              },
              {
                title: 'United States Markets',
                subtitle: 'S&P 500 / Nasdaq / Fed Policy / Treasuries',
                outlook: activeRec.usOutlook,
                actions: activeRec.usActions,
              },
              {
                title: 'Global Markets',
                subtitle: 'Developed Ex-US / EM / Gold / FX Balance',
                outlook: activeRec.globalOutlook,
                actions: activeRec.globalActions,
              },
            ].map((region) => (
              <section
                key={region.title}
                className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between"
              >
                <div>
                  <h3 className="text-base font-semibold text-slate-900">{region.title}</h3>
                  <p className="text-xs text-slate-500 mt-0.5 mb-4">{region.subtitle}</p>
                  <p className="text-sm leading-relaxed text-slate-700 whitespace-pre-line">
                    {region.outlook}
                  </p>
                </div>

                {region.actions && region.actions.length > 0 && (
                  <div className="mt-6 pt-4 border-t border-slate-100">
                    <h4 className="text-xs font-semibold text-slate-900 mb-2.5">
                      Recommended Actions
                    </h4>
                    <ul className="space-y-2">
                      {region.actions.map((act, idx) => (
                        <li
                          key={idx}
                          className="text-xs leading-relaxed text-slate-700 flex items-start gap-2"
                        >
                          <span className="font-mono text-teal-700 font-semibold shrink-0">
                            0{idx + 1}.
                          </span>
                          <span>{act}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            ))}
          </div>

          {activeRec.sources && activeRec.sources.length > 0 && (
            <section className="bg-white border border-slate-200 rounded-xl p-5">
              <h3 className="text-xs font-semibold text-slate-900 mb-3">
                Live Market Benchmarks &amp; References
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {activeRec.sources.map((src, i) => {
                  const { title, uri } = parseSourceEntry(src);
                  if (!uri) {
                    return (
                      <div key={i} className="text-xs text-slate-600 truncate">
                        {title}
                      </div>
                    );
                  }
                  return (
                    <a
                      key={i}
                      href={uri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors"
                    >
                      <span className="truncate">{title}</span>
                      <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    </a>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};
