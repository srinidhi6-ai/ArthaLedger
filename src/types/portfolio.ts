export type AssetClass =
  | 'IN_EQUITY'
  | 'US_EQUITY'
  | 'GLOBAL_EQUITY'
  | 'MUTUAL_FUND'
  | 'NPS'
  | 'EPF'
  | 'BOND'
  | 'REIT'
  | 'INVIT'
  | 'OTHER';

export type Geography = 'INDIA' | 'US' | 'GLOBAL';
export type CurrencyCode = 'INR' | 'USD';
export type HoldingSource = 'MANUAL' | 'STATEMENT' | 'DAILY_SYNC';
export type OwnerRelation =
  | 'Self'
  | 'Spouse'
  | 'Son'
  | 'Daughter'
  | 'Parent'
  | 'HUF'
  | 'Joint'
  | 'Other';

export type MaritalStatus =
  | 'Single'
  | 'Married'
  | 'Married with Kids'
  | 'Empty Nester'
  | 'Retired';

export type RiskAppetite =
  | 'Conservative'
  | 'Moderate'
  | 'Balanced Growth'
  | 'Aggressive';

export type EmploymentStability =
  | 'Salaried Stable'
  | 'Variable / Tech'
  | 'Business / Self-Employed'
  | 'Retired';

export interface InvestorLifeProfile {
  investorAge: number;
  retirementTargetAge: number;
  maritalStatus: MaritalStatus;
  dependentsCount: number;
  childrenAges: string;
  riskAppetite: RiskAppetite;
  employmentStability: EmploymentStability;
  emergencyFundMonths: number;
  monthlyHouseholdExpense: number;
  majorLiabilities: string;
  upcomingGoals: string;
  taxResidencyAndBracket: string;
  familyHealthAndInsurance: string;
}

export interface UserSettings {
  uid: string;
  email: string;
  displayName: string;
  baseCurrency: CurrencyCode;
  autoDailySync: boolean;
  lastDailySyncDate: string;
  usdToInr: number;
  lifeProfile?: InvestorLifeProfile;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Holding {
  id: string;
  uid: string;
  name: string;
  symbol: string;
  assetClass: AssetClass;
  geography: Geography;
  currency: CurrencyCode;
  exchange: string;
  quantity: number;
  avgCost: number;
  currentPrice: number;
  previousClose: number;
  couponRate: number;
  sipAmount?: number;
  sipDay?: number;
  ownerRelation?: OwnerRelation;
  holderName?: string;
  maturityDate: string;
  dividendCutoffDate?: string;
  dividendValue?: number;
  source: HoldingSource;
  notes: string;
  lastPriceDate: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface HoldingInput {
  name: string;
  symbol: string;
  assetClass: AssetClass;
  geography: Geography;
  currency: CurrencyCode;
  exchange: string;
  quantity: number;
  avgCost: number;
  currentPrice: number;
  previousClose: number;
  couponRate: number;
  sipAmount?: number;
  sipDay?: number;
  ownerRelation?: OwnerRelation;
  holderName?: string;
  maturityDate: string;
  dividendCutoffDate?: string;
  dividendValue?: number;
  source: HoldingSource;
  notes: string;
  lastPriceDate: string;
}

export interface DailySnapshot {
  id: string;
  uid: string;
  date: string;
  totalValueInr: number;
  totalCostInr: number;
  totalValueUsd: number;
  usdToInr: number;
  dayChangeInr: number;
  holdingsCount: number;
  indiaValueInr: number;
  usValueInr: number;
  globalValueInr: number;
  equityValueInr: number;
  retirementValueInr: number;
  fixedIncomeValueInr: number;
  realAssetsValueInr: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StatementImportRecord {
  id: string;
  uid: string;
  fileName: string;
  brokerOrInstitution: string;
  statementDate: string;
  itemsCount: number;
  status: 'APPLIED';
  createdAt?: unknown;
}

export interface ParsedStatementItem {
  matchedExistingId: string | null;
  action: 'ADD' | 'UPDATE';
  name: string;
  symbol: string;
  assetClass: AssetClass;
  geography: Geography;
  currency: CurrencyCode;
  exchange: string;
  quantity: number;
  avgCost: number;
  currentPrice: number;
  couponRate: number;
  sipAmount?: number;
  sipDay?: number;
  ownerRelation?: OwnerRelation;
  holderName?: string;
  maturityDate: string;
  dividendCutoffDate?: string;
  dividendValue?: number;
  notes: string;
  selected: boolean;
}

export interface ParsedStatementResponse {
  brokerOrInstitution: string;
  statementDate: string;
  items: Omit<ParsedStatementItem, 'selected'>[];
}

export interface DailyPriceUpdateItem {
  id: string;
  symbol: string;
  newPrice: number;
  previousClose: number;
  priceDate?: string;
  method: 'MARKET_QUOTE' | 'DAILY_ACCRUAL' | 'UNCHANGED';
  note: string;
}

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface DailyUpdateResponse {
  usdToInr: number;
  asOfDate: string;
  updates: DailyPriceUpdateItem[];
  sources: GroundingSource[];
}

export type InvestmentVerdict =
  | 'STRONG_HOLD'
  | 'ACCUMULATE'
  | 'HOLD'
  | 'TRIM_REBALANCE'
  | 'REVIEW_EXIT';

export interface HoldingRecommendation {
  holdingId: string;
  symbol: string;
  name: string;
  ownerRelation: string;
  assetClass: string;
  verdict: InvestmentVerdict;
  portfolioRole: string;
  sipGuidance: string;
  analysis: string;
  recommendedAction: string;
}

export interface MarketRecommendationData {
  id?: string;
  uid?: string;
  generatedDate: string;
  lifeContextSnapshot?: string;
  summary: string;
  indiaOutlook: string;
  usOutlook: string;
  globalOutlook: string;
  indiaActions: string[];
  usActions: string[];
  globalActions: string[];
  holdingAnalyses?: HoldingRecommendation[];
  sources: string[];
  createdAt?: unknown;
}

export interface ChatHoldingOperation {
  operation: 'UPDATE' | 'ADD' | 'DELETE';
  holdingId?: string;
  reason: string;
  name?: string;
  symbol?: string;
  assetClass?: AssetClass;
  geography?: Geography;
  currency?: CurrencyCode;
  exchange?: string;
  quantity?: number;
  avgCost?: number;
  currentPrice?: number;
  previousClose?: number;
  couponRate?: number;
  sipAmount?: number;
  sipDay?: number;
  ownerRelation?: OwnerRelation;
  holderName?: string;
  maturityDate?: string;
  dividendCutoffDate?: string;
  dividendValue?: number;
  notes?: string;
}

export interface AdvisorChatMessage {
  id: string;
  uid: string;
  role: 'user' | 'assistant';
  content: string;
  followUpQuestions?: string[];
  suggestedProfileSummary?: string;
  suggestedProfilePatch?: Partial<InvestorLifeProfile>;
  profileApplied?: boolean;
  suggestedRecordSummary?: string;
  suggestedHoldingOperations?: ChatHoldingOperation[];
  recordCorrectionsApplied?: boolean;
  createdAt?: unknown;
}

export interface AdvisorChatResponse {
  reply: string;
  followUpQuestions: string[];
  suggestedProfileSummary: string;
  suggestedProfilePatch: Partial<InvestorLifeProfile> | null;
  suggestedRecordSummary: string;
  suggestedHoldingOperations: ChatHoldingOperation[];
}

export interface HoldingDividendAnnouncement {
  title: string;
  cutoffOrExDate: string;
  amountOrRate: string;
  status: string;
  summary: string;
  sourceName: string;
  sourceUrl?: string;
}

export interface HoldingNewsItem {
  title: string;
  publishedDate: string;
  sourceName: string;
  sourceUrl: string;
  summary: string;
  category: string;
}

export interface HoldingUpdatesResponse {
  holdingId: string;
  symbol: string;
  name: string;
  fetchedAt: string;
  dividendAnnouncements: HoldingDividendAnnouncement[];
  topNews: HoldingNewsItem[];
  sources: GroundingSource[];
}

export interface HoldingPulseStatus {
  holdingId: string;
  hasDividendAlert: boolean;
  hasNewsAlert: boolean;
  headlineCount: number;
  latestHeadline?: string;
  latestDate?: string;
}

