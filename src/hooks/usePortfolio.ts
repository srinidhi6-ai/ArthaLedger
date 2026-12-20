import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from '../lib/firebase';
import { computePortfolioMetrics, getTodayDateStr } from '../lib/portfolioUtils';
import type {
  AdvisorChatMessage,
  AdvisorChatResponse,
  ChatHoldingOperation,
  CurrencyCode,
  DailySnapshot,
  DailyUpdateResponse,
  Holding,
  HoldingInput,
  InvestorLifeProfile,
  MarketRecommendationData,
  OwnerRelation,
  ParsedStatementItem,
  StatementImportRecord,
  UserSettings,
} from '../types/portfolio';

export function sanitizeLifeProfile(input: InvestorLifeProfile): InvestorLifeProfile {
  const clampInt = (val: unknown, min: number, max: number) => {
    const n = Math.round(Number(val));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
  };
  return {
    investorAge: clampInt(input.investorAge, 0, 110),
    retirementTargetAge: clampInt(input.retirementTargetAge, 0, 110),
    maritalStatus: input.maritalStatus || 'Married',
    dependentsCount: clampInt(input.dependentsCount, 0, 20),
    childrenAges: String(input.childrenAges || '').trim().slice(0, 80),
    riskAppetite: input.riskAppetite || 'Balanced Growth',
    employmentStability: input.employmentStability || 'Salaried Stable',
    emergencyFundMonths: clampInt(input.emergencyFundMonths, 0, 120),
    monthlyHouseholdExpense: Math.max(
      0,
      Number.isFinite(Number(input.monthlyHouseholdExpense)) ? Number(input.monthlyHouseholdExpense) : 0,
    ),
    majorLiabilities: String(input.majorLiabilities || '').trim().slice(0, 240),
    upcomingGoals: String(input.upcomingGoals || '').trim().slice(0, 400),
    taxResidencyAndBracket: String(input.taxResidencyAndBracket || '').trim().slice(0, 120),
    familyHealthAndInsurance: String(input.familyHealthAndInsurance || '').trim().slice(0, 200),
  };
}

function sanitizeHoldingInput(input: HoldingInput) {
  const today = getTodayDateStr();
  return {
    name: (input.name || 'Unnamed Asset').trim().slice(0, 160),
    symbol: (input.symbol || 'ASSET').trim().toUpperCase().slice(0, 40),
    assetClass: input.assetClass,
    geography: input.geography,
    currency: input.currency,
    exchange: (input.exchange || '').trim().slice(0, 40),
    quantity: Math.max(0, Number.isFinite(input.quantity) ? Number(input.quantity) : 0),
    avgCost: Math.max(0, Number.isFinite(input.avgCost) ? Number(input.avgCost) : 0),
    currentPrice: Math.max(0, Number.isFinite(input.currentPrice) ? Number(input.currentPrice) : 0),
    previousClose: Math.max(
      0,
      Number.isFinite(input.previousClose) ? Number(input.previousClose) : Number(input.currentPrice) || 0,
    ),
    couponRate: Math.min(100, Math.max(0, Number.isFinite(input.couponRate) ? Number(input.couponRate) : 0)),
    sipAmount: Math.max(0, Number.isFinite(input.sipAmount) ? Number(input.sipAmount) : 0),
    sipDay: Math.min(31, Math.max(0, Math.round(Number.isFinite(input.sipDay) ? Number(input.sipDay) : 0))),
    ownerRelation: input.ownerRelation || 'Self',
    holderName: (input.holderName || '').trim().slice(0, 80),
    maturityDate: (input.maturityDate || '').trim().slice(0, 20),
    dividendCutoffDate: (input.dividendCutoffDate || '').trim().slice(0, 20),
    dividendValue: Math.max(
      0,
      Number.isFinite(input.dividendValue) ? Number(input.dividendValue) : 0,
    ),
    source: input.source || 'MANUAL',
    notes: (input.notes || '').trim().slice(0, 400),
    lastPriceDate: /^\d{4}-\d{2}-\d{2}$/.test(input.lastPriceDate) ? input.lastPriceDate : today,
  };
}

const LOCAL_WORKSPACE_KEY = 'arthaledger_local_workspace_v1';
const LOCAL_UID = 'local-device';

interface LocalWorkspaceData {
  settings: UserSettings;
  holdings: Holding[];
  snapshots: DailySnapshot[];
  statementImports: StatementImportRecord[];
  recommendations: MarketRecommendationData[];
  advisorMessages: AdvisorChatMessage[];
  chatPatches: Record<string, Partial<InvestorLifeProfile>>;
  chatHoldingOps: Record<string, ChatHoldingOperation[]>;
}

function createDefaultLocalSettings(): UserSettings {
  return {
    uid: LOCAL_UID,
    email: 'local@device',
    displayName: 'Local Workspace',
    baseCurrency: 'INR',
    autoDailySync: true,
    lastDailySyncDate: '',
    usdToInr: 85.2,
  };
}

function loadLocalWorkspace(): LocalWorkspaceData {
  const fallback: LocalWorkspaceData = {
    settings: createDefaultLocalSettings(),
    holdings: [],
    snapshots: [],
    statementImports: [],
    recommendations: [],
    advisorMessages: [],
    chatPatches: {},
    chatHoldingOps: {},
  };
  try {
    const raw = window.localStorage.getItem(LOCAL_WORKSPACE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LocalWorkspaceData>;
    return {
      settings: parsed.settings ? { ...createDefaultLocalSettings(), ...parsed.settings } : fallback.settings,
      holdings: Array.isArray(parsed.holdings) ? parsed.holdings : [],
      snapshots: Array.isArray(parsed.snapshots) ? parsed.snapshots : [],
      statementImports: Array.isArray(parsed.statementImports) ? parsed.statementImports : [],
      recommendations: Array.isArray(parsed.recommendations) ? parsed.recommendations : [],
      advisorMessages: Array.isArray(parsed.advisorMessages) ? parsed.advisorMessages : [],
      chatPatches: parsed.chatPatches && typeof parsed.chatPatches === 'object' ? parsed.chatPatches : {},
      chatHoldingOps: parsed.chatHoldingOps && typeof parsed.chatHoldingOps === 'object' ? parsed.chatHoldingOps : {},
    };
  } catch {
    return fallback;
  }
}

function saveLocalWorkspace(data: LocalWorkspaceData) {
  try {
    window.localStorage.setItem(LOCAL_WORKSPACE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

function makeLocalId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function usePortfolio() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [snapshots, setSnapshots] = useState<DailySnapshot[]>([]);
  const [statementImports, setStatementImports] = useState<StatementImportRecord[]>([]);
  const [recommendations, setRecommendations] = useState<MarketRecommendationData[]>([]);
  const [advisorMessages, setAdvisorMessages] = useState<AdvisorChatMessage[]>([]);
  const [chatPatches, setChatPatches] = useState<Record<string, Partial<InvestorLifeProfile>>>({});
  const [chatHoldingOps, setChatHoldingOps] = useState<Record<string, ChatHoldingOperation[]>>({});
  const [isChatResponding, setIsChatResponding] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [dataLoading, setDataLoading] = useState(true);
  const [isSyncingDaily, setIsSyncingDaily] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [isGeneratingInsights, setIsGeneratingInsights] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const autoSyncTriggeredRef = useRef<string | null>(null);
  const settingsReadyRef = useRef(false);
  const signInInFlightRef = useRef(false);

  useEffect(() => {
    void getRedirectResult(auth).catch((error) => {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code || '')
          : '';
      if (code && code !== 'auth/no-auth-event') {
        setAuthError(`Could not complete Google sign-in (${code}). Please try again.`);
      }
    });

    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (firebaseUser) {
        setAuthError(null);
        signInInFlightRef.current = false;
        setIsSigningIn(false);
      }
      if (!firebaseUser) {
        const local = loadLocalWorkspace();
        setSettings(local.settings);
        setHoldings(local.holdings);
        setSnapshots(local.snapshots);
        setStatementImports(local.statementImports);
        setRecommendations(local.recommendations);
        setAdvisorMessages(local.advisorMessages);
        setChatPatches(local.chatPatches);
        setChatHoldingOps(local.chatHoldingOps);
        setChatError(null);
        setDataLoading(false);
        settingsReadyRef.current = true;
        autoSyncTriggeredRef.current = null;
      }
    });
    return unsubscribe;
  }, []);

  // Persist local workspace changes automatically when signed out
  useEffect(() => {
    if (!authReady || user || !settings) return;
    saveLocalWorkspace({
      settings,
      holdings,
      snapshots,
      statementImports,
      recommendations,
      advisorMessages,
      chatPatches,
      chatHoldingOps,
    });
  }, [
    authReady,
    user,
    settings,
    holdings,
    snapshots,
    statementImports,
    recommendations,
    advisorMessages,
    chatPatches,
    chatHoldingOps,
  ]);

  // Ensure user profile document exists and subscribe to user data
  useEffect(() => {
    if (!authReady || !user) return;

    const uid = user.uid;
    let cancelled = false;
    setDataLoading(true);

    const userDocRef = doc(db, 'users', uid);

    async function ensureUserDoc() {
      try {
        const snap = await getDoc(userDocRef);
        if (!snap.exists() && !cancelled) {
          const initialSettings: UserSettings = {
            uid,
            email: (user?.email || 'user@arthaledger.app').slice(0, 200),
            displayName: (user?.displayName || 'Portfolio Investor').slice(0, 120),
            baseCurrency: 'INR',
            autoDailySync: true,
            lastDailySyncDate: '',
            usdToInr: 85.2,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await setDoc(userDocRef, initialSettings);
        }
        settingsReadyRef.current = true;
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, `users/${uid}`);
      }
    }

    void ensureUserDoc();

    const unsubUser = onSnapshot(
      userDocRef,
      (snap) => {
        if (snap.exists()) {
          setSettings(snap.data() as UserSettings);
          settingsReadyRef.current = true;
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, `users/${uid}`);
      },
    );

    const holdingsCol = collection(db, 'users', uid, 'holdings');
    const holdingsQ = query(holdingsCol, where('uid', '==', uid), limit(200));
    const unsubHoldings = onSnapshot(
      holdingsQ,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<Holding, 'id'>),
        }));
        setHoldings(list);
        setDataLoading(false);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, `users/${uid}/holdings`);
      },
    );

    const snapshotsCol = collection(db, 'users', uid, 'snapshots');
    const snapshotsQ = query(
      snapshotsCol,
      where('uid', '==', uid),
      orderBy('date', 'asc'),
      limit(90),
    );
    const unsubSnapshots = onSnapshot(
      snapshotsQ,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<DailySnapshot, 'id'>),
        }));
        setSnapshots(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, `users/${uid}/snapshots`);
      },
    );

    const importsCol = collection(db, 'users', uid, 'statementImports');
    const importsQ = query(
      importsCol,
      where('uid', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(20),
    );
    const unsubImports = onSnapshot(
      importsQ,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<StatementImportRecord, 'id'>),
        }));
        setStatementImports(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, `users/${uid}/statementImports`);
      },
    );

    const recsCol = collection(db, 'users', uid, 'recommendations');
    const recsQ = query(
      recsCol,
      where('uid', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(10),
    );
    const unsubRecs = onSnapshot(
      recsQ,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<MarketRecommendationData, 'id'>),
        }));
        setRecommendations(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, `users/${uid}/recommendations`);
      },
    );

    const chatCol = collection(db, 'users', uid, 'advisorMessages');
    const chatQ = query(
      chatCol,
      where('uid', '==', uid),
      orderBy('createdAt', 'asc'),
      limit(60),
    );
    const unsubChat = onSnapshot(
      chatQ,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<AdvisorChatMessage, 'id'>),
        }));
        setAdvisorMessages(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, `users/${uid}/advisorMessages`);
      },
    );

    return () => {
      cancelled = true;
      unsubUser();
      unsubHoldings();
      unsubSnapshots();
      unsubImports();
      unsubRecs();
      unsubChat();
    };
  }, [authReady, user]);

  const usdToInr = settings?.usdToInr && settings.usdToInr > 0 ? settings.usdToInr : 85.2;
  const baseCurrency: CurrencyCode = settings?.baseCurrency ?? 'INR';

  const metrics = useMemo(
    () => computePortfolioMetrics(holdings, usdToInr),
    [holdings, usdToInr],
  );

  const upsertTodaySnapshot = useCallback(
    async (targetHoldings: Holding[], rate: number) => {
      const today = getTodayDateStr();
      const computed = computePortfolioMetrics(targetHoldings, rate);

      const payload = {
        totalValueInr: Number(computed.totalValueInr.toFixed(2)),
        totalCostInr: Number(computed.totalCostInr.toFixed(2)),
        totalValueUsd: Number(computed.totalValueUsd.toFixed(2)),
        usdToInr: Number(rate.toFixed(2)),
        dayChangeInr: Number(computed.dayChangeInr.toFixed(2)),
        holdingsCount: targetHoldings.length,
        indiaValueInr: Number(computed.indiaValueInr.toFixed(2)),
        usValueInr: Number(computed.usValueInr.toFixed(2)),
        globalValueInr: Number(computed.globalValueInr.toFixed(2)),
        equityValueInr: Number(computed.equityValueInr.toFixed(2)),
        retirementValueInr: Number(computed.retirementValueInr.toFixed(2)),
        fixedIncomeValueInr: Number(computed.fixedIncomeValueInr.toFixed(2)),
        realAssetsValueInr: Number(computed.realAssetsValueInr.toFixed(2)),
      };

      if (!user) {
        setSnapshots((prev) => {
          const nextItem: DailySnapshot = {
            id: today,
            uid: LOCAL_UID,
            date: today,
            ...payload,
          };
          const idx = prev.findIndex((s) => s.date === today);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = nextItem;
            return copy;
          }
          return [...prev, nextItem].sort((a, b) => a.date.localeCompare(b.date)).slice(-90);
        });
        return;
      }

      const uid = user.uid;
      const snapRef = doc(db, 'users', uid, 'snapshots', today);

      try {
        const existingSnap = await getDoc(snapRef);
        if (existingSnap.exists()) {
          await updateDoc(snapRef, {
            ...payload,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(snapRef, {
            uid,
            date: today,
            ...payload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `users/${uid}/snapshots/${today}`);
      }
    },
    [user],
  );

  const signInWithGoogle = useCallback(async () => {
    if (signInInFlightRef.current) return;
    signInInFlightRef.current = true;
    setIsSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code || '')
          : '';
      if (code === 'auth/cancelled-popup-request' || code === 'auth/popup-closed-by-user') {
        return;
      }
      if (code === 'auth/popup-blocked') {
        setAuthError('Pop-up was blocked by your browser. Please allow pop-ups for this site and try again.');
        return;
      }
      if (code === 'auth/unauthorized-domain') {
        setAuthError('This app domain is not authorized in Firebase Authentication. Add localhost (or your domain) in Firebase Console.');
        return;
      }
      if (code === 'auth/network-request-failed') {
        setAuthError('Network error while signing in. Please check your connection and try again.');
        return;
      }
      setAuthError(
        code
          ? `Could not complete Google sign-in (${code}). Please try again.`
          : 'Could not complete Google sign-in. Please try again.',
      );
    } finally {
      signInInFlightRef.current = false;
      setIsSigningIn(false);
    }
  }, []);

  const signInWithGoogleRedirect = useCallback(async () => {
    signInInFlightRef.current = true;
    setIsSigningIn(true);
    setAuthError(null);
    try {
      await signInWithRedirect(auth, googleProvider);
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code || '')
          : '';
      setAuthError(
        code
          ? `Could not start redirect sign-in (${code}). Please try again.`
          : 'Could not start redirect sign-in. Please try again.',
      );
      signInInFlightRef.current = false;
      setIsSigningIn(false);
    }
  }, []);

  const cancelSignIn = useCallback(() => {
    signInInFlightRef.current = false;
    setIsSigningIn(false);
  }, []);

  const signOutUser = useCallback(async () => {
    await signOut(auth);
  }, []);

  const updatePreferences = useCallback(
    async (updates: { baseCurrency?: CurrencyCode; autoDailySync?: boolean }) => {
      if (!user) {
        setSettings((prev) => ({
          ...(prev ?? createDefaultLocalSettings()),
          ...updates,
        }));
        return;
      }
      const uid = user.uid;
      const userRef = doc(db, 'users', uid);
      try {
        await updateDoc(userRef, {
          ...updates,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
      }
    },
    [user],
  );

  const updateLifeProfile = useCallback(
    async (profile: InvestorLifeProfile) => {
      const sanitized = sanitizeLifeProfile(profile);
      if (!user) {
        setSettings((prev) => ({
          ...(prev ?? createDefaultLocalSettings()),
          lifeProfile: sanitized,
        }));
        return;
      }
      const uid = user.uid;
      const userRef = doc(db, 'users', uid);
      try {
        await updateDoc(userRef, {
          lifeProfile: sanitized,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
      }
    },
    [user],
  );

  const addHolding = useCallback(
    async (input: HoldingInput) => {
      const sanitized = sanitizeHoldingInput(input);
      if (!user) {
        const created: Holding = { id: makeLocalId('hld'), uid: LOCAL_UID, ...sanitized };
        const nextHoldings: Holding[] = [...holdings, created];
        setHoldings(nextHoldings);
        await upsertTodaySnapshot(nextHoldings, usdToInr);
        return;
      }
      const uid = user.uid;
      const holdingRef = doc(collection(db, 'users', uid, 'holdings'));
      try {
        await setDoc(holdingRef, {
          uid,
          ...sanitized,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        const nextHoldings: Holding[] = [
          ...holdings,
          { id: holdingRef.id, uid, ...sanitized },
        ];
        await upsertTodaySnapshot(nextHoldings, usdToInr);
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, `users/${uid}/holdings/${holdingRef.id}`);
      }
    },
    [user, holdings, usdToInr, upsertTodaySnapshot],
  );

  const updateHolding = useCallback(
    async (holdingId: string, input: HoldingInput) => {
      const sanitized = sanitizeHoldingInput({ ...input, source: 'MANUAL' });
      if (!user) {
        const nextHoldings = holdings.map((h) =>
          h.id === holdingId ? { ...h, ...sanitized } : h,
        );
        setHoldings(nextHoldings);
        await upsertTodaySnapshot(nextHoldings, usdToInr);
        return;
      }
      const uid = user.uid;
      const holdingRef = doc(db, 'users', uid, 'holdings', holdingId);
      try {
        await updateDoc(holdingRef, {
          ...sanitized,
          updatedAt: serverTimestamp(),
        });
        const nextHoldings = holdings.map((h) =>
          h.id === holdingId ? { ...h, ...sanitized } : h,
        );
        await upsertTodaySnapshot(nextHoldings, usdToInr);
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `users/${uid}/holdings/${holdingId}`);
      }
    },
    [user, holdings, usdToInr, upsertTodaySnapshot],
  );

  const deleteHolding = useCallback(
    async (holdingId: string) => {
      if (!user) {
        const nextHoldings = holdings.filter((h) => h.id !== holdingId);
        setHoldings(nextHoldings);
        await upsertTodaySnapshot(nextHoldings, usdToInr);
        return;
      }
      const uid = user.uid;
      const holdingRef = doc(db, 'users', uid, 'holdings', holdingId);
      try {
        await deleteDoc(holdingRef);
        const nextHoldings = holdings.filter((h) => h.id !== holdingId);
        await upsertTodaySnapshot(nextHoldings, usdToInr);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `users/${uid}/holdings/${holdingId}`);
      }
    },
    [user, holdings, usdToInr, upsertTodaySnapshot],
  );

  const recordSipInstallment = useCallback(
    async (holding: Holding, customAmount?: number) => {
      const installment = customAmount !== undefined ? customAmount : (holding.sipAmount ?? 0);
      if (installment <= 0) return;

      const today = getTodayDateStr();
      const isCorpus =
        (holding.assetClass === 'EPF' || holding.assetClass === 'NPS') &&
        holding.quantity === 1;

      let nextQty = holding.quantity;
      let nextAvgCost = holding.avgCost;
      let nextPrice = holding.currentPrice;

      if (isCorpus) {
        nextAvgCost = Number((holding.avgCost + installment).toFixed(2));
        nextPrice = Number((holding.currentPrice + installment).toFixed(2));
      } else if (holding.currentPrice > 0) {
        const addedUnits = installment / holding.currentPrice;
        nextQty = Number((holding.quantity + addedUnits).toFixed(4));
        const totalOldCost = holding.quantity * holding.avgCost;
        nextAvgCost = Number(((totalOldCost + installment) / nextQty).toFixed(4));
      } else {
        nextAvgCost = Number((holding.avgCost + installment).toFixed(2));
      }

      const nextSipAmount = Math.max(0, Number(holding.sipAmount ?? installment));
      const nextSipDay = Math.min(31, Math.max(0, Math.round(Number(holding.sipDay ?? 0))));
      const nextHoldings = holdings.map((h) =>
        h.id === holding.id
          ? {
              ...h,
              quantity: nextQty,
              avgCost: nextAvgCost,
              currentPrice: nextPrice,
              sipAmount: nextSipAmount,
              sipDay: nextSipDay,
              source: 'MANUAL' as const,
              lastPriceDate: today,
            }
          : h,
      );

      if (!user) {
        setHoldings(nextHoldings);
        await upsertTodaySnapshot(nextHoldings, usdToInr);
        setSyncMessage(
          `Logged SIP installment (${holding.currency} ${installment.toLocaleString()}) into ${holding.symbol}.`,
        );
        return;
      }

      const uid = user.uid;
      const holdingRef = doc(db, 'users', uid, 'holdings', holding.id);

      try {
        await updateDoc(holdingRef, {
          quantity: nextQty,
          avgCost: nextAvgCost,
          ...(isCorpus ? { currentPrice: nextPrice } : {}),
          sipAmount: nextSipAmount,
          sipDay: nextSipDay,
          source: 'MANUAL',
          lastPriceDate: today,
          updatedAt: serverTimestamp(),
        });

        await upsertTodaySnapshot(nextHoldings, usdToInr);
        setSyncMessage(
          `Logged SIP installment (${holding.currency} ${installment.toLocaleString()}) into ${holding.symbol}.`,
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `users/${uid}/holdings/${holding.id}`);
      }
    },
    [user, holdings, usdToInr, upsertTodaySnapshot],
  );

  const updateHoldingRelation = useCallback(
    async (holdingId: string, ownerRelation: OwnerRelation, holderName = '') => {
      const cleanName = holderName.trim().slice(0, 80);
      if (!user) {
        setHoldings((prev) =>
          prev.map((h) =>
            h.id === holdingId ? { ...h, ownerRelation, holderName: cleanName } : h,
          ),
        );
        return;
      }
      const uid = user.uid;
      const holdingRef = doc(db, 'users', uid, 'holdings', holdingId);
      try {
        await updateDoc(holdingRef, {
          ownerRelation,
          holderName: cleanName,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `users/${uid}/holdings/${holdingId}`);
      }
    },
    [user],
  );

  const runDailyUpdate = useCallback(
    async (isAutomatic = false) => {
      if (holdings.length === 0 || isSyncingDaily) return;
      const today = getTodayDateStr();
      setIsSyncingDaily(true);
      setSyncError(null);
      setSyncMessage(isAutomatic ? 'Running automatic daily market sync...' : 'Fetching daily market prices...');

      try {
        const response = await fetch('/api/portfolio/daily-update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            holdings,
            currentUsdToInr: usdToInr,
            todayDate: today,
          }),
        });

        const data = (await response.json()) as DailyUpdateResponse & { error?: string };
        if (!response.ok) {
          throw new Error(data.error || 'Daily price sync failed.');
        }

        const nextRate = data.usdToInr > 0 ? data.usdToInr : usdToInr;
        const updatesById = new Map(data.updates.map((u) => [u.id, u]));

        if (!user) {
          const updatedHoldings: Holding[] = holdings.map((h) => {
            const upd = updatesById.get(h.id);
            if (!upd) return h;
            const newPrice = upd.newPrice >= 0 ? Number(upd.newPrice) : h.currentPrice;
            const prevClose = upd.previousClose >= 0 ? Number(upd.previousClose) : h.currentPrice;
            const resolvedPriceDate =
              upd.priceDate && /^\d{4}-\d{2}-\d{2}$/.test(upd.priceDate)
                ? upd.priceDate
                : upd.method === 'UNCHANGED'
                  ? h.lastPriceDate || today
                  : today;
            const nextSource = upd.method === 'UNCHANGED' ? h.source : ('DAILY_SYNC' as const);
            return {
              ...h,
              currentPrice: newPrice,
              previousClose: prevClose,
              lastPriceDate: resolvedPriceDate,
              source: nextSource,
            };
          });
          setHoldings(updatedHoldings);
          setSettings((prev) => ({
            ...(prev ?? createDefaultLocalSettings()),
            lastDailySyncDate: today,
            usdToInr: Number(nextRate.toFixed(2)),
          }));
          await upsertTodaySnapshot(updatedHoldings, nextRate);
        } else {
          const uid = user.uid;
          const batch = writeBatch(db);
          const updatedHoldings: Holding[] = holdings.map((h) => {
            const upd = updatesById.get(h.id);
            if (!upd) return h;

            const newPrice = upd.newPrice >= 0 ? Number(upd.newPrice) : h.currentPrice;
            const prevClose = upd.previousClose >= 0 ? Number(upd.previousClose) : h.currentPrice;
            const resolvedPriceDate =
              upd.priceDate && /^\d{4}-\d{2}-\d{2}$/.test(upd.priceDate)
                ? upd.priceDate
                : upd.method === 'UNCHANGED'
                  ? h.lastPriceDate || today
                  : today;
            const nextSource = upd.method === 'UNCHANGED' ? h.source : ('DAILY_SYNC' as const);
            const ref = doc(db, 'users', uid, 'holdings', h.id);
            batch.update(ref, {
              currentPrice: newPrice,
              previousClose: prevClose,
              lastPriceDate: resolvedPriceDate,
              source: nextSource,
              updatedAt: serverTimestamp(),
            });
            return {
              ...h,
              currentPrice: newPrice,
              previousClose: prevClose,
              lastPriceDate: resolvedPriceDate,
              source: nextSource,
            };
          });

          const userRef = doc(db, 'users', uid);
          batch.update(userRef, {
            lastDailySyncDate: today,
            usdToInr: Number(nextRate.toFixed(2)),
            updatedAt: serverTimestamp(),
          });

          try {
            await batch.commit();
          } catch (fsError) {
            handleFirestoreError(fsError, OperationType.WRITE, `users/${uid}/holdings`);
          }

          await upsertTodaySnapshot(updatedHoldings, nextRate);
        }

        const quotedCount = data.updates.filter((u) => u.method === 'MARKET_QUOTE').length;
        const accruedCount = data.updates.filter((u) => u.method === 'DAILY_ACCRUAL').length;
        const unresolvedSymbols = data.updates
          .filter(
            (u) =>
              u.method === 'UNCHANGED' &&
              /unavailable/i.test(u.note || ''),
          )
          .map((u) => u.symbol);

        const unresolvedSuffix =
          unresolvedSymbols.length > 0
            ? ` · Quote unavailable for: ${unresolvedSymbols.join(', ')}`
            : '';

        setSyncMessage(
          `Synced ${today}: ${quotedCount} live quotes, ${accruedCount} yield accruals, USD/INR ₹${nextRate.toFixed(2)}${unresolvedSuffix}`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to complete daily price update.';
        setSyncError(msg);
        setSyncMessage(null);
      } finally {
        setIsSyncingDaily(false);
      }
    },
    [user, holdings, isSyncingDaily, usdToInr, upsertTodaySnapshot],
  );

  // Automatic daily tracking check when dashboard loads on a new day
  useEffect(() => {
    if (!authReady || !settings || dataLoading) return;
    if (!settings.autoDailySync || holdings.length === 0) return;

    const today = getTodayDateStr();
    if (settings.lastDailySyncDate !== today && autoSyncTriggeredRef.current !== today) {
      autoSyncTriggeredRef.current = today;
      void runDailyUpdate(true);
    }
  }, [authReady, settings, dataLoading, holdings.length, runDailyUpdate]);

  const applyStatementItems = useCallback(
    async (
      items: ParsedStatementItem[],
      meta: { fileName: string; brokerOrInstitution: string; statementDate: string },
    ) => {
      const today = getTodayDateStr();
      const selectedItems = items.filter((item) => item.selected);
      if (selectedItems.length === 0) return;

      const activeUid = user ? user.uid : LOCAL_UID;
      const batch = user ? writeBatch(db) : null;
      const nextHoldingsMap = new Map(holdings.map((h) => [h.id, h]));

      for (const item of selectedItems) {
        const sanitized = sanitizeHoldingInput({
          name: item.name,
          symbol: item.symbol,
          assetClass: item.assetClass,
          geography: item.geography,
          currency: item.currency,
          exchange: item.exchange,
          quantity: item.quantity,
          avgCost: item.avgCost,
          currentPrice: item.currentPrice,
          previousClose: item.currentPrice,
          couponRate: item.couponRate,
          sipAmount: item.sipAmount ?? 0,
          sipDay: item.sipDay ?? 0,
          ownerRelation: item.ownerRelation || 'Self',
          holderName: item.holderName || '',
          maturityDate: item.maturityDate,
          dividendCutoffDate: item.dividendCutoffDate || '',
          dividendValue: item.dividendValue ?? 0,
          source: 'STATEMENT',
          notes: item.notes,
          lastPriceDate: today,
        });

        if (item.action === 'UPDATE' && item.matchedExistingId && nextHoldingsMap.has(item.matchedExistingId)) {
          const existing = nextHoldingsMap.get(item.matchedExistingId)!;
          const preservedSip =
            sanitized.sipAmount > 0 ? sanitized.sipAmount : Math.max(0, existing.sipAmount ?? 0);
          const preservedSipDay =
            sanitized.sipDay > 0 ? sanitized.sipDay : Math.max(0, existing.sipDay ?? 0);
          const preservedDivCutoff =
            sanitized.dividendCutoffDate || existing.dividendCutoffDate || '';
          const preservedDivValue =
            sanitized.dividendValue > 0
              ? sanitized.dividendValue
              : Math.max(0, existing.dividendValue ?? 0);
          const preservedRelation =
            item.ownerRelation && item.ownerRelation !== 'Self'
              ? item.ownerRelation
              : existing.ownerRelation || sanitized.ownerRelation;
          const preservedHolderName =
            sanitized.holderName || existing.holderName || '';
          if (batch && user) {
            const ref = doc(db, 'users', user.uid, 'holdings', existing.id);
            batch.update(ref, {
              quantity: sanitized.quantity,
              avgCost: sanitized.avgCost,
              currentPrice: sanitized.currentPrice,
              previousClose: existing.currentPrice,
              couponRate: sanitized.couponRate,
              sipAmount: preservedSip,
              sipDay: preservedSipDay,
              dividendCutoffDate: preservedDivCutoff,
              dividendValue: preservedDivValue,
              ownerRelation: preservedRelation,
              holderName: preservedHolderName,
              source: 'STATEMENT',
              lastPriceDate: today,
              notes: sanitized.notes,
              updatedAt: serverTimestamp(),
            });
          }
          nextHoldingsMap.set(existing.id, {
            ...existing,
            quantity: sanitized.quantity,
            avgCost: sanitized.avgCost,
            currentPrice: sanitized.currentPrice,
            previousClose: existing.currentPrice,
            couponRate: sanitized.couponRate,
            sipAmount: preservedSip,
            sipDay: preservedSipDay,
            dividendCutoffDate: preservedDivCutoff,
            dividendValue: preservedDivValue,
            ownerRelation: preservedRelation,
            holderName: preservedHolderName,
            source: 'STATEMENT',
            lastPriceDate: today,
            notes: sanitized.notes,
          });
        } else if (batch && user) {
          const newRef = doc(collection(db, 'users', user.uid, 'holdings'));
          batch.set(newRef, {
            uid: user.uid,
            ...sanitized,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          nextHoldingsMap.set(newRef.id, {
            id: newRef.id,
            uid: user.uid,
            ...sanitized,
          });
        } else {
          const newId = makeLocalId('hld');
          nextHoldingsMap.set(newId, {
            id: newId,
            uid: activeUid,
            ...sanitized,
          });
        }
      }

      const importRecord: Omit<StatementImportRecord, 'id'> = {
        uid: activeUid,
        fileName: (meta.fileName || 'Statement').slice(0, 160),
        brokerOrInstitution: (meta.brokerOrInstitution || 'Brokerage / Depository').slice(0, 120),
        statementDate: (meta.statementDate || today).slice(0, 20),
        itemsCount: selectedItems.length,
        status: 'APPLIED',
      };

      const nextHoldingsList = Array.from(nextHoldingsMap.values());
      if (!user || !batch) {
        setHoldings(nextHoldingsList);
        setStatementImports((prev) => [
          { id: makeLocalId('imp'), ...importRecord },
          ...prev,
        ].slice(0, 20));
        await upsertTodaySnapshot(nextHoldingsList, usdToInr);
        return;
      }

      const importRef = doc(collection(db, 'users', user.uid, 'statementImports'));
      batch.set(importRef, {
        ...importRecord,
        createdAt: serverTimestamp(),
      });

      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}/holdings`);
      }

      await upsertTodaySnapshot(nextHoldingsList, usdToInr);
    },
    [user, holdings, usdToInr, upsertTodaySnapshot],
  );

  const generateMarketRecommendations = useCallback(
    async (profileOverride?: InvestorLifeProfile) => {
      if (isGeneratingInsights) return;
      const activeUid = user ? user.uid : LOCAL_UID;
      setIsGeneratingInsights(true);
      setSyncError(null);

      try {
        const activeProfile = profileOverride
          ? sanitizeLifeProfile(profileOverride)
          : settings?.lifeProfile ?? null;

        const response = await fetch('/api/portfolio/recommendations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            baseCurrency,
            summaryMetrics: metrics,
            lifeProfile: activeProfile,
            holdings: holdings.map((h) => {
              const pnlPct =
                h.avgCost > 0 ? ((h.currentPrice - h.avgCost) / h.avgCost) * 100 : 0;
              return {
                id: h.id,
                name: h.name,
                symbol: h.symbol,
                assetClass: h.assetClass,
                geography: h.geography,
                currency: h.currency,
                exchange: h.exchange,
                quantity: h.quantity,
                currentPrice: h.currentPrice,
                avgCost: h.avgCost,
                unrealizedPnlPct: Number(pnlPct.toFixed(2)),
                couponRate: h.couponRate,
                monthlySipAmount: h.sipAmount ?? 0,
                sipDay: h.sipDay ?? 0,
                ownerRelation: h.ownerRelation || 'Self',
                holderName: h.holderName || '',
                maturityDate: h.maturityDate || '',
                dividendCutoffDate: h.dividendCutoffDate || '',
                dividendValue: h.dividendValue ?? 0,
                notes: h.notes || '',
              };
            }),
          }),
        });

        const data = (await response.json()) as MarketRecommendationData & { error?: string };
        if (!response.ok) {
          throw new Error(data.error || 'Failed to generate market recommendations.');
        }

        const today = getTodayDateStr();
        const VALID_VERDICTS = new Set([
          'STRONG_HOLD',
          'ACCUMULATE',
          'HOLD',
          'TRIM_REBALANCE',
          'REVIEW_EXIT',
        ]);
        const normalizedAnalyses = Array.isArray(data.holdingAnalyses)
          ? data.holdingAnalyses.slice(0, 200).map((item) => {
              const v = String(item.verdict || 'HOLD').toUpperCase();
              return {
                holdingId: String(item.holdingId || '').slice(0, 128),
                symbol: String(item.symbol || 'ASSET').slice(0, 40),
                name: String(item.name || 'Holding').slice(0, 160),
                ownerRelation: String(item.ownerRelation || 'Self').slice(0, 40),
                assetClass: String(item.assetClass || 'OTHER').slice(0, 40),
                verdict: (VALID_VERDICTS.has(v) ? v : 'HOLD') as
                  | 'STRONG_HOLD'
                  | 'ACCUMULATE'
                  | 'HOLD'
                  | 'TRIM_REBALANCE'
                  | 'REVIEW_EXIT',
                portfolioRole: String(item.portfolioRole || 'Core Allocation').slice(0, 80),
                sipGuidance: String(item.sipGuidance || 'No active SIP').slice(0, 200),
                analysis: String(item.analysis || '').slice(0, 800),
                recommendedAction: String(item.recommendedAction || '').slice(0, 400),
              };
            })
          : [];

        const basePayload = {
          uid: activeUid,
          generatedDate: /^\d{4}-\d{2}-\d{2}$/.test(data.generatedDate || '')
            ? data.generatedDate
            : today,
          lifeContextSnapshot: String(data.lifeContextSnapshot || '').slice(0, 600),
          summary: (data.summary || 'Portfolio analysis generated.').slice(0, 2000),
          indiaOutlook: (data.indiaOutlook || 'No India outlook returned.').slice(0, 3000),
          usOutlook: (data.usOutlook || 'No US outlook returned.').slice(0, 3000),
          globalOutlook: (data.globalOutlook || 'No Global outlook returned.').slice(0, 3000),
          indiaActions: (data.indiaActions || []).slice(0, 8).map((s) => String(s).slice(0, 400)),
          usActions: (data.usActions || []).slice(0, 8).map((s) => String(s).slice(0, 400)),
          globalActions: (data.globalActions || []).slice(0, 8).map((s) => String(s).slice(0, 400)),
          holdingAnalyses: normalizedAnalyses,
          sources: (data.sources || []).slice(0, 8).map((s) => String(s).slice(0, 400)),
        };

        if (!user) {
          const localRec: MarketRecommendationData = { id: makeLocalId('rec'), ...basePayload };
          setRecommendations((prev) => [localRec, ...prev].slice(0, 10));
          return;
        }

        const recRef = doc(collection(db, 'users', user.uid, 'recommendations'));
        try {
          await setDoc(recRef, {
            ...basePayload,
            createdAt: serverTimestamp(),
          });
        } catch (fsError) {
          handleFirestoreError(
            fsError,
            OperationType.CREATE,
            `users/${user.uid}/recommendations/${recRef.id}`,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to generate recommendations.';
        setSyncError(msg);
      } finally {
        setIsGeneratingInsights(false);
      }
    },
    [user, isGeneratingInsights, settings?.lifeProfile, baseCurrency, metrics, holdings],
  );

  const enrichedAdvisorMessages = useMemo(
    () =>
      advisorMessages.map((msg) => ({
        ...msg,
        suggestedProfilePatch: chatPatches[msg.id],
        suggestedHoldingOperations: chatHoldingOps[msg.id],
      })),
    [advisorMessages, chatPatches, chatHoldingOps],
  );

  const sendAdvisorMessage = useCallback(
    async (rawText: string) => {
      const content = rawText.trim().slice(0, 3900);
      if (!content || isChatResponding) return;
      const activeUid = user ? user.uid : LOCAL_UID;
      setIsChatResponding(true);
      setChatError(null);

      try {
        if (!user) {
          setAdvisorMessages((prev) => [
            ...prev,
            { id: makeLocalId('msg'), uid: LOCAL_UID, role: 'user' as const, content },
          ].slice(-60));
        } else {
          const userMsgRef = doc(collection(db, 'users', user.uid, 'advisorMessages'));
          try {
            await setDoc(userMsgRef, {
              uid: user.uid,
              role: 'user',
              content,
              createdAt: serverTimestamp(),
            });
          } catch (fsErr) {
            handleFirestoreError(
              fsErr,
              OperationType.CREATE,
              `users/${user.uid}/advisorMessages/${userMsgRef.id}`,
            );
          }
        }

        const historyForApi = [
          ...advisorMessages.slice(-12).map((m) => ({ role: m.role, content: m.content })),
          { role: 'user' as const, content },
        ];

        const response = await fetch('/api/portfolio/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: historyForApi,
            baseCurrency,
            summaryMetrics: metrics,
            lifeProfile: settings?.lifeProfile ?? null,
            latestRecommendationSummary: recommendations[0]?.summary || '',
            holdings: holdings.map((h) => {
              const pnlPct =
                h.avgCost > 0 ? ((h.currentPrice - h.avgCost) / h.avgCost) * 100 : 0;
              return {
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
                previousClose: h.previousClose,
                unrealizedPnlPct: Number(pnlPct.toFixed(2)),
                couponRate: h.couponRate,
                sipAmount: h.sipAmount ?? 0,
                sipDay: h.sipDay ?? 0,
                ownerRelation: h.ownerRelation || 'Self',
                holderName: h.holderName || '',
                maturityDate: h.maturityDate || '',
                dividendCutoffDate: h.dividendCutoffDate || '',
                dividendValue: h.dividendValue ?? 0,
                lastPriceDate: h.lastPriceDate || '',
                notes: h.notes || '',
              };
            }),
          }),
        });

        const data = (await response.json()) as AdvisorChatResponse & { error?: string };
        if (!response.ok) {
          throw new Error(data.error || 'Gemini Chat LLM could not respond right now.');
        }

        const followUps = (data.followUpQuestions || [])
          .slice(0, 5)
          .map((q) => String(q).slice(0, 380));
        const profileSummary = String(data.suggestedProfileSummary || '').slice(0, 380);
        const recordOps = Array.isArray(data.suggestedHoldingOperations)
          ? data.suggestedHoldingOperations.slice(0, 20)
          : [];
        const recordSummary = String(data.suggestedRecordSummary || '').slice(0, 380);
        const assistantContent = (data.reply || 'I reviewed your portfolio. Let me know what you would like to explore next.').slice(0, 3900);

        if (!user) {
          const msgId = makeLocalId('msg');
          if (data.suggestedProfilePatch && Object.keys(data.suggestedProfilePatch).length > 0) {
            setChatPatches((prev) => ({
              ...prev,
              [msgId]: data.suggestedProfilePatch!,
            }));
          }
          if (recordOps.length > 0) {
            setChatHoldingOps((prev) => ({
              ...prev,
              [msgId]: recordOps,
            }));
          }
          setAdvisorMessages((prev) => [
            ...prev,
            {
              id: msgId,
              uid: LOCAL_UID,
              role: 'assistant' as const,
              content: assistantContent,
              followUpQuestions: followUps,
              suggestedProfileSummary: profileSummary,
              profileApplied: false,
              suggestedRecordSummary: recordSummary,
              recordCorrectionsApplied: false,
            },
          ].slice(-60));
          return;
        }

        const assistantRef = doc(collection(db, 'users', user.uid, 'advisorMessages'));
        if (data.suggestedProfilePatch && Object.keys(data.suggestedProfilePatch).length > 0) {
          setChatPatches((prev) => ({
            ...prev,
            [assistantRef.id]: data.suggestedProfilePatch!,
          }));
        }
        if (recordOps.length > 0) {
          setChatHoldingOps((prev) => ({
            ...prev,
            [assistantRef.id]: recordOps,
          }));
        }

        try {
          await setDoc(assistantRef, {
            uid: activeUid,
            role: 'assistant',
            content: assistantContent,
            followUpQuestions: followUps,
            suggestedProfileSummary: profileSummary,
            profileApplied: false,
            suggestedRecordSummary: recordSummary,
            recordCorrectionsApplied: false,
            createdAt: serverTimestamp(),
          });
        } catch (fsErr) {
          handleFirestoreError(
            fsErr,
            OperationType.CREATE,
            `users/${user.uid}/advisorMessages/${assistantRef.id}`,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to send message.';
        setChatError(msg);
      } finally {
        setIsChatResponding(false);
      }
    },
    [
      user,
      isChatResponding,
      advisorMessages,
      baseCurrency,
      metrics,
      settings?.lifeProfile,
      recommendations,
      holdings,
    ],
  );

  const applyChatProfileUpdate = useCallback(
    async (messageId: string, patch: Partial<InvestorLifeProfile>) => {
      const base: InvestorLifeProfile = settings?.lifeProfile ?? {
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
      const merged = sanitizeLifeProfile({ ...base, ...patch });
      await updateLifeProfile(merged);

      if (!user) {
        setAdvisorMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, profileApplied: true } : m)),
        );
        return;
      }

      const msgRef = doc(db, 'users', user.uid, 'advisorMessages', messageId);
      try {
        await updateDoc(msgRef, { profileApplied: true });
      } catch (fsErr) {
        handleFirestoreError(fsErr, OperationType.UPDATE, `users/${user.uid}/advisorMessages/${messageId}`);
      }
    },
    [user, settings?.lifeProfile, updateLifeProfile],
  );

  const applyChatRecordCorrections = useCallback(
    async (messageId: string, operations: ChatHoldingOperation[]) => {
      if (operations.length === 0) return;
      const activeUid = user ? user.uid : LOCAL_UID;
      const today = getTodayDateStr();
      const batch = user ? writeBatch(db) : null;
      const nextHoldingsMap = new Map(holdings.map((h) => [h.id, h]));
      let appliedCount = 0;

      for (const op of operations) {
        if (op.operation === 'UPDATE' && op.holdingId && nextHoldingsMap.has(op.holdingId)) {
          const existing = nextHoldingsMap.get(op.holdingId)!;
          const sanitized = sanitizeHoldingInput({
            name: op.name ?? existing.name,
            symbol: op.symbol ?? existing.symbol,
            assetClass: op.assetClass ?? existing.assetClass,
            geography: op.geography ?? existing.geography,
            currency: op.currency ?? existing.currency,
            exchange: op.exchange ?? existing.exchange,
            quantity: op.quantity !== undefined ? op.quantity : existing.quantity,
            avgCost: op.avgCost !== undefined ? op.avgCost : existing.avgCost,
            currentPrice: op.currentPrice !== undefined ? op.currentPrice : existing.currentPrice,
            previousClose:
              op.previousClose !== undefined ? op.previousClose : existing.previousClose,
            couponRate: op.couponRate !== undefined ? op.couponRate : existing.couponRate,
            sipAmount: op.sipAmount !== undefined ? op.sipAmount : (existing.sipAmount ?? 0),
            sipDay: op.sipDay !== undefined ? op.sipDay : (existing.sipDay ?? 0),
            ownerRelation: op.ownerRelation ?? existing.ownerRelation ?? 'Self',
            holderName: op.holderName !== undefined ? op.holderName : (existing.holderName ?? ''),
            maturityDate: op.maturityDate !== undefined ? op.maturityDate : existing.maturityDate,
            dividendCutoffDate:
              op.dividendCutoffDate !== undefined
                ? op.dividendCutoffDate
                : (existing.dividendCutoffDate ?? ''),
            dividendValue:
              op.dividendValue !== undefined ? op.dividendValue : (existing.dividendValue ?? 0),
            source: 'MANUAL',
            notes: op.notes !== undefined ? op.notes : existing.notes,
            lastPriceDate: existing.lastPriceDate || today,
          });
          if (batch && user) {
            const ref = doc(db, 'users', user.uid, 'holdings', existing.id);
            batch.update(ref, {
              ...sanitized,
              updatedAt: serverTimestamp(),
            });
          }
          nextHoldingsMap.set(existing.id, { ...existing, ...sanitized });
          appliedCount++;
        } else if (op.operation === 'ADD' && op.name && op.symbol) {
          const inferredGeo =
            op.geography || (op.assetClass === 'US_EQUITY' ? 'US' : 'INDIA');
          const inferredCurr =
            op.currency || (inferredGeo === 'US' ? 'USD' : 'INR');
          const price = op.currentPrice ?? op.avgCost ?? 0;
          const sanitized = sanitizeHoldingInput({
            name: op.name,
            symbol: op.symbol,
            assetClass: op.assetClass || (inferredGeo === 'US' ? 'US_EQUITY' : 'IN_EQUITY'),
            geography: inferredGeo,
            currency: inferredCurr,
            exchange: op.exchange || (inferredGeo === 'US' ? 'NASDAQ' : 'NSE'),
            quantity: op.quantity ?? 1,
            avgCost: op.avgCost ?? price,
            currentPrice: price,
            previousClose: op.previousClose ?? price,
            couponRate: op.couponRate ?? 0,
            sipAmount: op.sipAmount ?? 0,
            sipDay: op.sipDay ?? 0,
            ownerRelation: op.ownerRelation || 'Self',
            holderName: op.holderName || '',
            maturityDate: op.maturityDate || '',
            dividendCutoffDate: op.dividendCutoffDate || '',
            dividendValue: op.dividendValue ?? 0,
            source: 'MANUAL',
            notes: op.notes || 'Added via Gemini Chat LLM',
            lastPriceDate: today,
          });
          if (batch && user) {
            const newRef = doc(collection(db, 'users', user.uid, 'holdings'));
            batch.set(newRef, {
              uid: user.uid,
              ...sanitized,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            nextHoldingsMap.set(newRef.id, { id: newRef.id, uid: user.uid, ...sanitized });
          } else {
            const newId = makeLocalId('hld');
            nextHoldingsMap.set(newId, { id: newId, uid: activeUid, ...sanitized });
          }
          appliedCount++;
        } else if (op.operation === 'DELETE' && op.holdingId && nextHoldingsMap.has(op.holdingId)) {
          if (batch && user) {
            const ref = doc(db, 'users', user.uid, 'holdings', op.holdingId);
            batch.delete(ref);
          }
          nextHoldingsMap.delete(op.holdingId);
          appliedCount++;
        }
      }

      const nextList = Array.from(nextHoldingsMap.values());
      if (!user || !batch) {
        setHoldings(nextList);
        setAdvisorMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, recordCorrectionsApplied: true } : m)),
        );
        await upsertTodaySnapshot(nextList, usdToInr);
        if (appliedCount > 0) {
          setSyncMessage(
            `Applied ${appliedCount} record ${appliedCount === 1 ? 'change' : 'changes'} from Gemini Chat LLM.`,
          );
        }
        return;
      }

      const msgRef = doc(db, 'users', user.uid, 'advisorMessages', messageId);
      batch.update(msgRef, { recordCorrectionsApplied: true });

      try {
        await batch.commit();
      } catch (fsErr) {
        handleFirestoreError(fsErr, OperationType.WRITE, `users/${user.uid}/holdings`);
      }

      await upsertTodaySnapshot(nextList, usdToInr);
      if (appliedCount > 0) {
        setSyncMessage(
          `Applied ${appliedCount} record ${appliedCount === 1 ? 'change' : 'changes'} from Gemini Chat LLM.`,
        );
      }
    },
    [user, holdings, usdToInr, upsertTodaySnapshot],
  );

  const clearAdvisorChat = useCallback(async () => {
    if (advisorMessages.length === 0) return;
    if (!user) {
      setAdvisorMessages([]);
      setChatPatches({});
      setChatHoldingOps({});
      setChatError(null);
      return;
    }
    const uid = user.uid;
    const batch = writeBatch(db);
    for (const m of advisorMessages) {
      batch.delete(doc(db, 'users', uid, 'advisorMessages', m.id));
    }
    try {
      await batch.commit();
      setChatPatches({});
      setChatHoldingOps({});
      setChatError(null);
    } catch (fsErr) {
      handleFirestoreError(fsErr, OperationType.DELETE, `users/${uid}/advisorMessages`);
    }
  }, [user, advisorMessages]);

  const loadSamplePortfolio = useCallback(async () => {
    if (holdings.length > 0) return;
    const today = getTodayDateStr();

    const samples: HoldingInput[] = [
      {
        name: 'Reliance Industries Ltd',
        symbol: 'RELIANCE',
        assetClass: 'IN_EQUITY',
        geography: 'INDIA',
        currency: 'INR',
        exchange: 'NSE',
        quantity: 85,
        avgCost: 1245,
        currentPrice: 1318.4,
        previousClose: 1304.1,
        couponRate: 0.4,
        maturityDate: '',
        source: 'MANUAL',
        notes: 'Core Indian energy & retail equity holding',
        lastPriceDate: today,
      },
      {
        name: 'HDFC Bank Ltd',
        symbol: 'HDFCBANK',
        assetClass: 'IN_EQUITY',
        geography: 'INDIA',
        currency: 'INR',
        exchange: 'NSE',
        quantity: 120,
        avgCost: 1580,
        currentPrice: 1742.5,
        previousClose: 1731.0,
        couponRate: 1.1,
        maturityDate: '',
        source: 'MANUAL',
        notes: 'Private banking core position',
        lastPriceDate: today,
      },
      {
        name: 'Vanguard S&P 500 ETF',
        symbol: 'VOO',
        assetClass: 'US_EQUITY',
        geography: 'US',
        currency: 'USD',
        exchange: 'NYSE ARCA',
        quantity: 14,
        avgCost: 465,
        currentPrice: 548.2,
        previousClose: 545.6,
        couponRate: 1.3,
        sipAmount: 500,
        sipDay: 5,
        maturityDate: '',
        source: 'MANUAL',
        notes: 'Core US large-cap index exposure',
        lastPriceDate: today,
      },
      {
        name: 'NVIDIA Corporation',
        symbol: 'NVDA',
        assetClass: 'US_EQUITY',
        geography: 'US',
        currency: 'USD',
        exchange: 'NASDAQ',
        quantity: 28,
        avgCost: 98.5,
        currentPrice: 136.4,
        previousClose: 134.1,
        couponRate: 0.03,
        maturityDate: '',
        source: 'MANUAL',
        notes: 'US semiconductor growth sleeve',
        lastPriceDate: today,
      },
      {
        name: 'NPS Tier I (Scheme E/C/G)',
        symbol: 'NPS-T1',
        assetClass: 'NPS',
        geography: 'INDIA',
        currency: 'INR',
        exchange: 'PFRDA / HDFC PFM',
        quantity: 1,
        avgCost: 620000,
        currentPrice: 748500,
        previousClose: 747950,
        couponRate: 10.5,
        sipAmount: 15000,
        sipDay: 10,
        maturityDate: '',
        source: 'MANUAL',
        notes: '75% Equity / 15% Corp Bond / 10% G-Sec',
        lastPriceDate: today,
      },
      {
        name: 'EPF Provident Fund',
        symbol: 'EPF-UAN',
        assetClass: 'EPF',
        geography: 'INDIA',
        currency: 'INR',
        exchange: 'EPFO',
        quantity: 1,
        avgCost: 940000,
        currentPrice: 1125000,
        previousClose: 1124745,
        couponRate: 8.25,
        sipAmount: 24000,
        sipDay: 1,
        maturityDate: '',
        source: 'MANUAL',
        notes: 'Annualized 8.25% EPFO interest accrual',
        lastPriceDate: today,
      },
      {
        name: 'Sovereign Gold Bond 2029',
        symbol: 'SGBFEB29',
        assetClass: 'BOND',
        geography: 'INDIA',
        currency: 'INR',
        exchange: 'RBI / NSE',
        quantity: 30,
        avgCost: 5450,
        currentPrice: 7680,
        previousClose: 7645,
        couponRate: 2.5,
        maturityDate: '2029-02-28',
        source: 'MANUAL',
        notes: '2.5% semi-annual sovereign gold coupon',
        lastPriceDate: today,
      },
      {
        name: 'Embassy Office Parks REIT',
        symbol: 'EMBASSY',
        assetClass: 'REIT',
        geography: 'INDIA',
        currency: 'INR',
        exchange: 'NSE',
        quantity: 450,
        avgCost: 342,
        currentPrice: 374.5,
        previousClose: 372.8,
        couponRate: 6.1,
        maturityDate: '',
        source: 'MANUAL',
        notes: 'Grade-A commercial office REIT distribution',
        lastPriceDate: today,
      },
      {
        name: 'IndiGrid Infrastructure Trust',
        symbol: 'INDIGRID',
        assetClass: 'INVIT',
        geography: 'INDIA',
        currency: 'INR',
        exchange: 'NSE',
        quantity: 900,
        avgCost: 134,
        currentPrice: 143.2,
        previousClose: 142.6,
        couponRate: 9.8,
        maturityDate: '',
        source: 'MANUAL',
        notes: 'Power transmission & solar InvIT quarterly payout',
        lastPriceDate: today,
      },
    ];

    if (!user) {
      const localList: Holding[] = samples.map((s) => ({
        id: makeLocalId('hld'),
        uid: LOCAL_UID,
        ...sanitizeHoldingInput(s),
      }));
      setHoldings(localList);
      await upsertTodaySnapshot(localList, usdToInr);
      return;
    }

    const uid = user.uid;
    const batch = writeBatch(db);
    const createdList: Holding[] = [];

    for (const s of samples) {
      const sanitized = sanitizeHoldingInput(s);
      const ref = doc(collection(db, 'users', uid, 'holdings'));
      batch.set(ref, {
        uid,
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      createdList.push({ id: ref.id, uid, ...sanitized });
    }

    try {
      await batch.commit();
      await upsertTodaySnapshot(createdList, usdToInr);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `users/${uid}/holdings`);
    }
  }, [user, holdings.length, usdToInr, upsertTodaySnapshot]);

  return {
    user,
    authReady,
    settings,
    holdings,
    snapshots,
    statementImports,
    recommendations,
    advisorMessages: enrichedAdvisorMessages,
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
    signInWithGoogleRedirect,
    cancelSignIn,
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
  };
}
