import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, type Part } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractJsonFromText<T>(rawText: string): T {
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as T;
  }
  return JSON.parse(candidate) as T;
}

function extractGroundingSources(response: {
  candidates?: Array<{
    groundingMetadata?: {
      groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
    };
  }>;
}): Array<{ title: string; uri: string }> {
  const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const seen = new Set<string>();
  const sources: Array<{ title: string; uri: string }> = [];
  for (const chunk of chunks) {
    const uri = chunk.web?.uri;
    const title = chunk.web?.title || uri || 'Market Source';
    if (uri && !seen.has(uri)) {
      seen.add(uri);
      sources.push({ title, uri });
    }
    if (sources.length >= 8) break;
  }
  return sources;
}

interface HoldingSyncInput {
  id: string;
  name: string;
  symbol: string;
  assetClass: string;
  geography: string;
  currency: string;
  exchange: string;
  quantity: number;
  currentPrice: number;
  previousClose: number;
  couponRate: number;
  lastPriceDate: string;
}

async function fetchYahooQuote(symbol: string): Promise<{ price: number; prevClose: number } | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      chart?: {
        result?: Array<{
          meta?: {
            regularMarketPrice?: number;
            chartPreviousClose?: number;
            previousClose?: number;
          };
          indicators?: {
            quote?: Array<{ close?: Array<number | null> }>;
          };
        }>;
      };
    };
    const result = data.chart?.result?.[0];
    const price = result?.meta?.regularMarketPrice;
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return null;

    const closes = (result?.indicators?.quote?.[0]?.close ?? []).filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0,
    );
    const prevBar = closes.length >= 2 ? closes[closes.length - 2] : undefined;
    const prevClose =
      prevBar ??
      result?.meta?.previousClose ??
      result?.meta?.chartPreviousClose ??
      price;

    return {
      price: Number(price.toFixed(4)),
      prevClose: Number(prevClose.toFixed(4)),
    };
  } catch {
    return null;
  }
}

async function fetchYahooQuoteForHolding(
  h: HoldingSyncInput,
): Promise<{ price: number; prevClose: number; tickerUsed: string } | null> {
  const rawSym = h.symbol.trim().toUpperCase();
  if (!rawSym) return null;

  const candidates: string[] = [];
  if (rawSym.includes('.')) {
    candidates.push(rawSym);
  } else if (
    h.geography === 'INDIA' ||
    h.currency === 'INR' ||
    ['IN_EQUITY', 'REIT', 'INVIT'].includes(h.assetClass)
  ) {
    candidates.push(`${rawSym}.NS`, `${rawSym}.BO`, rawSym);
  } else {
    candidates.push(rawSym);
  }

  for (const ticker of candidates) {
    const quote = await fetchYahooQuote(ticker);
    if (quote) {
      return { ...quote, tickerUsed: ticker };
    }
  }
  return null;
}

async function fetchIndianMutualFundNav(
  h: HoldingSyncInput,
): Promise<{ price: number; prevClose: number; schemeName: string } | null> {
  try {
    let schemeCode: string | null = /^\d{5,7}$/.test(h.symbol.trim()) ? h.symbol.trim() : null;
    if (!schemeCode) {
      const searchUrl = `https://api.mfapi.in/mf/search?q=${encodeURIComponent(h.name.trim())}`;
      const searchResp = await fetch(searchUrl, { signal: AbortSignal.timeout(6000) });
      if (!searchResp.ok) return null;
      const matches = (await searchResp.json()) as Array<{ schemeCode?: number; schemeName?: string }>;
      if (!Array.isArray(matches) || matches.length === 0) return null;
      const directGrowth = matches.find((m) =>
        /direct/i.test(m.schemeName || '') && /growth/i.test(m.schemeName || ''),
      );
      const chosen = directGrowth || matches[0];
      if (!chosen?.schemeCode) return null;
      schemeCode = String(chosen.schemeCode);
    }

    const navResp = await fetch(`https://api.mfapi.in/mf/${schemeCode}`, {
      signal: AbortSignal.timeout(6000),
    });
    if (!navResp.ok) return null;
    const navData = (await navResp.json()) as {
      meta?: { scheme_name?: string };
      data?: Array<{ nav?: string }>;
    };
    const latest = Number(navData.data?.[0]?.nav);
    const prev = Number(navData.data?.[1]?.nav);
    if (!Number.isFinite(latest) || latest <= 0) return null;

    return {
      price: Number(latest.toFixed(4)),
      prevClose: Number.isFinite(prev) && prev > 0 ? Number(prev.toFixed(4)) : Number(latest.toFixed(4)),
      schemeName: navData.meta?.scheme_name || h.name,
    };
  } catch {
    return null;
  }
}

function getHttpErrorInfo(err: unknown): { status: number; message: string; isQuota: boolean } {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return {
      status: 429,
      isQuota: true,
      message:
        'Gemini API rate limit or free-tier quota reached. Please wait a minute before retrying, or select a billing-enabled API key in Settings > Secrets.',
    };
  }
  if (lower.includes('403') || lower.includes('permission_denied') || lower.includes('api_key_invalid')) {
    return {
      status: 403,
      isQuota: false,
      message: 'Gemini API key is invalid or unauthorized. Please verify GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  return {
    status: 500,
    isQuota: false,
    message: raw || 'Unexpected server error.',
  };
}

async function callGeminiWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const raw = err instanceof Error ? err.message : String(err);
      const isTransient =
        raw.includes('429') ||
        raw.includes('RESOURCE_EXHAUSTED') ||
        raw.includes('503') ||
        raw.includes('UNAVAILABLE');
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 1200 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // 1. Daily Market Price & FX Sync (Live Yahoo Finance + AMFI MFAPI + Yield Accrual, optional Gemini fallback)
  app.post('/api/portfolio/daily-update', async (req: Request, res: Response) => {
    try {
      const { holdings, currentUsdToInr, todayDate } = req.body as {
        holdings?: HoldingSyncInput[];
        currentUsdToInr?: number;
        todayDate?: string;
      };

      if (!Array.isArray(holdings) || holdings.length === 0) {
        res.status(400).json({ error: 'No holdings provided for daily update.' });
        return;
      }

      const targetDate = todayDate || new Date().toISOString().slice(0, 10);
      const fxQuote = await fetchYahooQuote('INR=X');
      const resolvedFx = fxQuote?.price && fxQuote.price > 0 ? Number(fxQuote.price.toFixed(2)) : (currentUsdToInr || 85.2);

      const sources: Array<{ title: string; uri: string }> = [];
      if (fxQuote) {
        sources.push({ title: 'USD/INR Exchange Rate (Yahoo Finance)', uri: 'https://finance.yahoo.com/quote/INR=X' });
      }

      const unresolvedMarketHoldings: HoldingSyncInput[] = [];
      const updates: Array<{
        id: string;
        symbol: string;
        newPrice: number;
        previousClose: number;
        method: 'MARKET_QUOTE' | 'DAILY_ACCRUAL' | 'UNCHANGED';
        note: string;
      }> = [];

      await Promise.all(
        holdings.map(async (h) => {
          // 1. Mutual Funds -> Try AMFI MFAPI first, then Yahoo Finance ETF
          if (h.assetClass === 'MUTUAL_FUND') {
            const mfNav = await fetchIndianMutualFundNav(h);
            if (mfNav) {
              updates.push({
                id: h.id,
                symbol: h.symbol,
                newPrice: mfNav.price,
                previousClose: mfNav.prevClose,
                method: 'MARKET_QUOTE',
                note: `AMFI NAV (${mfNav.schemeName})`,
              });
              return;
            }
            const etfQuote = await fetchYahooQuoteForHolding(h);
            if (etfQuote) {
              updates.push({
                id: h.id,
                symbol: h.symbol,
                newPrice: etfQuote.price,
                previousClose: etfQuote.prevClose,
                method: 'MARKET_QUOTE',
                note: `Market quote (${etfQuote.tickerUsed})`,
              });
              return;
            }
            unresolvedMarketHoldings.push(h);
            return;
          }

          // 2. Listed Equities, REITs, InvITs, Listed Bonds/SGBs -> Yahoo Finance
          if (['IN_EQUITY', 'US_EQUITY', 'GLOBAL_EQUITY', 'REIT', 'INVIT', 'BOND'].includes(h.assetClass)) {
            const quote = await fetchYahooQuoteForHolding(h);
            if (quote) {
              updates.push({
                id: h.id,
                symbol: h.symbol,
                newPrice: quote.price,
                previousClose: quote.prevClose,
                method: 'MARKET_QUOTE',
                note: `Live quote (${quote.tickerUsed})`,
              });
              return;
            }
            if (h.assetClass === 'BOND' && h.couponRate > 0) {
              const accrued =
                h.lastPriceDate !== targetDate
                  ? Number((h.currentPrice * (1 + h.couponRate / 100 / 365)).toFixed(4))
                  : h.currentPrice;
              updates.push({
                id: h.id,
                symbol: h.symbol,
                newPrice: accrued,
                previousClose: h.currentPrice,
                method: h.lastPriceDate !== targetDate ? 'DAILY_ACCRUAL' : 'UNCHANGED',
                note: `${h.couponRate}% annual coupon daily accrual`,
              });
              return;
            }
            unresolvedMarketHoldings.push(h);
            return;
          }

          // 3. EPF, NPS, Other -> Daily yield accrual if couponRate > 0
          if (h.couponRate > 0 && h.lastPriceDate !== targetDate && h.currentPrice > 0) {
            const accrued = Number((h.currentPrice * (1 + h.couponRate / 100 / 365)).toFixed(2));
            updates.push({
              id: h.id,
              symbol: h.symbol,
              newPrice: accrued,
              previousClose: h.currentPrice,
              method: 'DAILY_ACCRUAL',
              note: `${h.couponRate}% p.a. daily interest accrual`,
            });
          } else {
            updates.push({
              id: h.id,
              symbol: h.symbol,
              newPrice: h.currentPrice,
              previousClose: h.previousClose || h.currentPrice,
              method: 'UNCHANGED',
              note: h.lastPriceDate === targetDate ? 'Already synced today' : 'Manual valuation preserved',
            });
          }
        }),
      );

      // 4. Optional Gemini Search fallback ONLY for unresolved listed symbols
      if (unresolvedMarketHoldings.length > 0 && process.env.GEMINI_API_KEY) {
        try {
          const ai = getGeminiClient();
          const prompt = `Find the latest available market closing price and previous close as of ${targetDate} for these assets. Return ONLY valid JSON:
{ "updates": [ { "id": "id", "symbol": "SYM", "newPrice": 0, "previousClose": 0, "method": "MARKET_QUOTE", "note": "source" } ] }
Assets: ${JSON.stringify(unresolvedMarketHoldings.map((u) => ({ id: u.id, name: u.name, symbol: u.symbol, currency: u.currency, exchange: u.exchange, currentPrice: u.currentPrice })))}`;

          const response = await callGeminiWithRetry(() =>
            ai.models.generateContent({
              model: 'gemini-4-hydrogen',
              contents: prompt,
              config: { tools: [{ googleSearch: {} }] },
            }),
          );
          if (response.text) {
            const parsed = extractJsonFromText<{
              updates?: Array<{
                id: string;
                symbol: string;
                newPrice: number;
                previousClose: number;
                method: 'MARKET_QUOTE' | 'DAILY_ACCRUAL' | 'UNCHANGED';
                note: string;
              }>;
            }>(response.text);
            const fallbackMap = new Map((parsed.updates || []).map((u) => [u.id, u]));
            for (const u of unresolvedMarketHoldings) {
              const found = fallbackMap.get(u.id);
              if (found && found.newPrice > 0) {
                updates.push(found);
              } else {
                updates.push({
                  id: u.id,
                  symbol: u.symbol,
                  newPrice: u.currentPrice,
                  previousClose: u.previousClose || u.currentPrice,
                  method: 'UNCHANGED',
                  note: 'Quote unavailable; preserved last price',
                });
              }
            }
            sources.push(...extractGroundingSources(response));
          }
        } catch {
          // Keep unresolved holdings unchanged rather than failing the whole sync
          for (const u of unresolvedMarketHoldings) {
            updates.push({
              id: u.id,
              symbol: u.symbol,
              newPrice: u.currentPrice,
              previousClose: u.previousClose || u.currentPrice,
              method: 'UNCHANGED',
              note: 'Live fallback unavailable; preserved last price',
            });
          }
        }
      } else {
        for (const u of unresolvedMarketHoldings) {
          updates.push({
            id: u.id,
            symbol: u.symbol,
            newPrice: u.currentPrice,
            previousClose: u.previousClose || u.currentPrice,
            method: 'UNCHANGED',
            note: 'Quote unavailable; preserved last price',
          });
        }
      }

      res.json({
        usdToInr: resolvedFx,
        asOfDate: targetDate,
        updates,
        sources: sources.slice(0, 8),
      });
    } catch (err) {
      const info = getHttpErrorInfo(err);
      res.status(info.status).json({ error: info.message });
    }
  });

  // 2. Statement Parser (PDF / Image / CSV / Pasted Text) using Gemini Multimodal + Structured JSON
  app.post('/api/portfolio/parse-statement', async (req: Request, res: Response) => {
    try {
      const { fileName, mimeType, fileBase64, textContent, existingHoldings } = req.body as {
        fileName?: string;
        mimeType?: string;
        fileBase64?: string;
        textContent?: string;
        existingHoldings?: Array<{
          id: string;
          name: string;
          symbol: string;
          assetClass: string;
          currency: string;
          quantity: number;
        }>;
      };

      if (!fileBase64 && (!textContent || !textContent.trim())) {
        res.status(400).json({ error: 'Please upload a statement file or paste statement text.' });
        return;
      }

      const ai = getGeminiClient();

      const parts: Part[] = [];
      if (fileBase64 && mimeType) {
        parts.push({
          inlineData: {
            mimeType,
            data: fileBase64,
          },
        });
      }

      const instructionText = `Analyze the provided financial statement (which may be a Zerodha/Groww/NSDL/CDSL CAS, EPFO passbook, NPS CRA statement, US brokerage statement from Schwab/INDmoney/Vested, Bond/NCD/SGB sheet, or REIT/InvIT holding statement).

Extract every portfolio holding or balance present. Match each extracted holding against the user's existing holdings list below if it represents the same asset (set matchedExistingId to that existing holding's id and action to "UPDATE"; otherwise set matchedExistingId to null and action to "ADD").

Guidelines:
- For EPF or lump-sum pension/bond balances without unit counts, set quantity = 1, avgCost = total contributed or balance, currentPrice = current total balance, symbol = e.g. "EPF-UAN" or "NPS-T1".
- Classify assetClass strictly as one of: IN_EQUITY, US_EQUITY, GLOBAL_EQUITY, MUTUAL_FUND, NPS, EPF, BOND, REIT, INVIT, OTHER.
- Classify geography strictly as one of: INDIA, US, GLOBAL.
- Classify currency strictly as INR or USD.
- Provide numeric values (0 if unknown, never NaN or null for numbers). If the statement mentions a recurring monthly SIP / installment amount or SIP date, extract sipAmount and sipDay (0 if not mentioned).
- Extract ownerRelation (default "Self" unless statement explicitly states Spouse, Son, Daughter, Parent, HUF, Joint, or Other) and holderName (holder's name if mentioned, else "").
- Keep notes under 150 characters.

File Name: ${fileName || 'Pasted Statement'}
Existing Holdings:
${JSON.stringify(existingHoldings || [], null, 2)}

${textContent ? `\nStatement Text Content:\n${textContent.slice(0, 60000)}` : ''}`;

      parts.push({ text: instructionText });

      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: { parts },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                brokerOrInstitution: {
                  type: Type.STRING,
                  description: 'Detected broker, depository, or institution name.',
                },
                statementDate: {
                  type: Type.STRING,
                  description: 'Statement date in YYYY-MM-DD format if found, else today.',
                },
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      matchedExistingId: {
                        type: Type.STRING,
                        nullable: true,
                        description: 'Existing holding ID if matched, or null.',
                      },
                      action: {
                        type: Type.STRING,
                        enum: ['ADD', 'UPDATE'],
                      },
                      name: { type: Type.STRING },
                      symbol: { type: Type.STRING },
                      assetClass: {
                        type: Type.STRING,
                        enum: [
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
                        ],
                      },
                      geography: {
                        type: Type.STRING,
                        enum: ['INDIA', 'US', 'GLOBAL'],
                      },
                      currency: {
                        type: Type.STRING,
                        enum: ['INR', 'USD'],
                      },
                      exchange: { type: Type.STRING },
                      quantity: { type: Type.NUMBER },
                      avgCost: { type: Type.NUMBER },
                      currentPrice: { type: Type.NUMBER },
                      couponRate: { type: Type.NUMBER },
                      sipAmount: { type: Type.NUMBER },
                      sipDay: { type: Type.INTEGER },
                      ownerRelation: {
                        type: Type.STRING,
                        enum: ['Self', 'Spouse', 'Son', 'Daughter', 'Parent', 'HUF', 'Joint', 'Other'],
                      },
                      holderName: { type: Type.STRING },
                      maturityDate: { type: Type.STRING },
                      notes: { type: Type.STRING },
                    },
                    required: [
                      'action',
                      'name',
                      'symbol',
                      'assetClass',
                      'geography',
                      'currency',
                      'exchange',
                      'quantity',
                      'avgCost',
                      'currentPrice',
                      'couponRate',
                      'sipAmount',
                      'sipDay',
                      'ownerRelation',
                      'holderName',
                      'maturityDate',
                      'notes',
                    ],
                  },
                },
              },
              required: ['brokerOrInstitution', 'statementDate', 'items'],
            },
          },
        }),
      );

      const rawText = response.text;
      if (!rawText) {
        throw new Error('Could not extract holdings from the provided statement.');
      }

      const parsed = JSON.parse(rawText);
      res.json(parsed);
    } catch (err) {
      const info = getHttpErrorInfo(err);
      if (!info.isQuota) {
        console.error('Parse statement error:', info.message);
      }
      res.status(info.status).json({ error: info.message });
    }
  });

  // 3. India, US & Global Market Recommendations + Per-Investment Analysis with Investor/Family Life Context
  app.post('/api/portfolio/recommendations', async (req: Request, res: Response) => {
    try {
      const { holdings, summaryMetrics, baseCurrency, lifeProfile } = req.body as {
        holdings?: Array<Record<string, unknown>>;
        summaryMetrics?: Record<string, unknown>;
        baseCurrency?: string;
        lifeProfile?: Record<string, unknown> | null;
      };

      const ai = getGeminiClient();
      const todayDate = new Date().toISOString().slice(0, 10);
      const inputHoldings = Array.isArray(holdings) ? holdings : [];

      const VALID_VERDICTS = new Set([
        'STRONG_HOLD',
        'ACCUMULATE',
        'HOLD',
        'TRIM_REBALANCE',
        'REVIEW_EXIT',
      ]);

      const formatLifeSnapshot = (lp: Record<string, unknown> | null | undefined): string => {
        if (!lp) return 'Life profile not provided — general balanced multi-asset assumptions applied.';
        const parts: string[] = [];
        if (Number(lp.investorAge) > 0) {
          parts.push(
            `Age ${lp.investorAge}${Number(lp.retirementTargetAge) > 0 ? ` (Retire ${lp.retirementTargetAge})` : ''}`,
          );
        }
        if (lp.maritalStatus) parts.push(String(lp.maritalStatus));
        if (Number(lp.dependentsCount) > 0) parts.push(`${lp.dependentsCount} dependents`);
        if (lp.childrenAges) parts.push(`Children: ${String(lp.childrenAges)}`);
        if (lp.riskAppetite) parts.push(`Risk: ${String(lp.riskAppetite)}`);
        if (lp.employmentStability) parts.push(String(lp.employmentStability));
        if (Number(lp.emergencyFundMonths) > 0) parts.push(`${lp.emergencyFundMonths}m emergency fund`);
        if (lp.upcomingGoals) parts.push(`Goals: ${String(lp.upcomingGoals)}`);
        return (parts.join(' · ') || 'Default investor profile').slice(0, 580);
      };

      const lifeContextSnapshot = formatLifeSnapshot(lifeProfile);

      const benchmarkDefs = [
        { symbol: '^NSEI', label: 'Nifty 50 (India)', url: 'https://finance.yahoo.com/quote/%5ENSEI' },
        { symbol: '^BSESN', label: 'BSE Sensex (India)', url: 'https://finance.yahoo.com/quote/%5EBSESN' },
        { symbol: 'INR=X', label: 'USD/INR Exchange Rate', url: 'https://finance.yahoo.com/quote/INR%3DX' },
        { symbol: '^GSPC', label: 'S&P 500 (US)', url: 'https://finance.yahoo.com/quote/%5EGSPC' },
        { symbol: '^IXIC', label: 'Nasdaq Composite (US)', url: 'https://finance.yahoo.com/quote/%5EIXIC' },
        { symbol: '^TNX', label: 'US 10Y Treasury Yield (%)', url: 'https://finance.yahoo.com/quote/%5ETNX' },
        { symbol: 'EFA', label: 'MSCI EAFE Developed Ex-US (EFA)', url: 'https://finance.yahoo.com/quote/EFA' },
        { symbol: 'EEM', label: 'MSCI Emerging Markets (EEM)', url: 'https://finance.yahoo.com/quote/EEM' },
        { symbol: 'GC=F', label: 'Gold Futures (USD/oz)', url: 'https://finance.yahoo.com/quote/GC%3DF' },
      ];

      const benchmarkResults = await Promise.all(
        benchmarkDefs.map(async (b) => {
          const q = await fetchYahooQuote(b.symbol);
          return { ...b, quote: q };
        }),
      );

      const liveBenchmarks = benchmarkResults
        .filter((b) => b.quote !== null)
        .map((b) => {
          const q = b.quote!;
          const chgPct = q.prevClose > 0 ? (((q.price - q.prevClose) / q.prevClose) * 100).toFixed(2) : '0.00';
          return {
            name: b.label,
            symbol: b.symbol,
            level: q.price,
            dayChangePct: `${Number(chgPct) >= 0 ? '+' : ''}${chgPct}%`,
          };
        });

      const benchmarkSources = benchmarkResults
        .filter((b) => b.quote !== null)
        .slice(0, 8)
        .map((b) => `${b.label}: ${b.quote!.price} | ${b.url}`);

      const prompt = `You are a fiduciary wealth advisor and institutional multi-asset portfolio strategist. Today's date is ${todayDate}.
Examine the live global market benchmarks provided below across India, US, and Global markets alongside the investor's portfolio and family life status.

Analyze TWO levels carefully using BOTH the live market levels AND the investor & family's current life status:
Level A — Portfolio & Regional Strategy (India, US, Global outlooks and 3–5 specific actions per region tailored to their age, dependents, emergency cushion, liabilities, insurance, tax residency, and upcoming goals).
Level B — Individual Investment Review ("holdingAnalyses"):
CRITICAL REQUIREMENT: You MUST analyze EACH AND EVERY holding listed in Current Holdings below (${inputHoldings.length} total holdings). Do NOT skip, merge, or summarize away ANY single holding—return one entry in "holdingAnalyses" for EVERY holding ID.
For each holding:
- Reference who owns it (ownerRelation: Self, Spouse, Son, Daughter, Parent, etc.), its current valuation, unrealized P&L %, coupon/yield %, active monthly SIP amount, asset class, and geography.
- Tailor the verdict and SIP/rebalancing advice to the family's life stage (emergency buffer adequacy, home loan/liabilities, child education horizon, retirement timeline, risk appetite, and family member goal alignment).
- "verdict" MUST be strictly one of: "STRONG_HOLD", "ACCUMULATE", "HOLD", "TRIM_REBALANCE", "REVIEW_EXIT".

Live Market Benchmarks (${todayDate}):
${JSON.stringify(liveBenchmarks, null, 2)}

User Base Currency: ${baseCurrency || 'INR'}
Investor & Family Life Status:
${JSON.stringify(lifeProfile || { note: 'Not specified yet' }, null, 2)}

Portfolio Summary Metrics:
${JSON.stringify(summaryMetrics || {}, null, 2)}

Current Holdings (${inputHoldings.length} positions — analyze ALL ${inputHoldings.length}):
${JSON.stringify(inputHoldings, null, 2)}`;

      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                generatedDate: { type: Type.STRING },
                summary: { type: Type.STRING },
                indiaOutlook: { type: Type.STRING },
                usOutlook: { type: Type.STRING },
                globalOutlook: { type: Type.STRING },
                indiaActions: { type: Type.ARRAY, items: { type: Type.STRING } },
                usActions: { type: Type.ARRAY, items: { type: Type.STRING } },
                globalActions: { type: Type.ARRAY, items: { type: Type.STRING } },
                holdingAnalyses: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      holdingId: { type: Type.STRING },
                      symbol: { type: Type.STRING },
                      name: { type: Type.STRING },
                      ownerRelation: { type: Type.STRING },
                      assetClass: { type: Type.STRING },
                      verdict: {
                        type: Type.STRING,
                        enum: [
                          'STRONG_HOLD',
                          'ACCUMULATE',
                          'HOLD',
                          'TRIM_REBALANCE',
                          'REVIEW_EXIT',
                        ],
                      },
                      portfolioRole: { type: Type.STRING },
                      sipGuidance: { type: Type.STRING },
                      analysis: { type: Type.STRING },
                      recommendedAction: { type: Type.STRING },
                    },
                    required: [
                      'holdingId',
                      'symbol',
                      'name',
                      'ownerRelation',
                      'assetClass',
                      'verdict',
                      'portfolioRole',
                      'sipGuidance',
                      'analysis',
                      'recommendedAction',
                    ],
                  },
                },
              },
              required: [
                'generatedDate',
                'summary',
                'indiaOutlook',
                'usOutlook',
                'globalOutlook',
                'indiaActions',
                'usActions',
                'globalActions',
                'holdingAnalyses',
              ],
            },
          },
        }),
      );

      const rawText = response.text;
      if (!rawText) {
        throw new Error('Empty response received from market strategy service.');
      }

      const parsed = extractJsonFromText<{
        generatedDate?: string;
        summary?: string;
        indiaOutlook?: string;
        usOutlook?: string;
        globalOutlook?: string;
        indiaActions?: string[];
        usActions?: string[];
        globalActions?: string[];
        holdingAnalyses?: Array<Record<string, unknown>>;
      }>(rawText);

      // Map and verify every single input holding is present in holdingAnalyses
      const rawAnalyses = Array.isArray(parsed.holdingAnalyses) ? parsed.holdingAnalyses : [];
      const matchedById = new Map<string, Record<string, unknown>>();
      for (const entry of rawAnalyses) {
        const hid = String(entry.holdingId || '').trim();
        if (hid) matchedById.set(hid, entry);
      }

      const missingHoldings = inputHoldings.filter((h) => {
        const hid = String(h.id || '');
        if (matchedById.has(hid)) return false;
        const sym = String(h.symbol || '').toUpperCase();
        const rel = String(h.ownerRelation || 'Self');
        const fallbackMatch = rawAnalyses.find(
          (e) =>
            String(e.symbol || '').toUpperCase() === sym &&
            String(e.ownerRelation || 'Self') === rel &&
            !Array.from(matchedById.values()).includes(e),
        );
        if (fallbackMatch && hid) {
          matchedById.set(hid, fallbackMatch);
          return false;
        }
        return true;
      });

      // Backfill any omitted holdings via structured JSON so 100% of user investments are analyzed
      if (missingHoldings.length > 0) {
        try {
          const backfillResp = await callGeminiWithRetry(() =>
            ai.models.generateContent({
              model: 'gemini-4-hydrogen',
              contents: `Provide individual holding analysis and recommendations for ONLY these remaining portfolio positions, tailored to the investor & family life status and macro context below.
Life Profile: ${JSON.stringify(lifeProfile || {})}
Macro Summary: ${(parsed.summary || '').slice(0, 600)}
Remaining Holdings: ${JSON.stringify(missingHoldings)}`,
              config: {
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    items: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          holdingId: { type: Type.STRING },
                          symbol: { type: Type.STRING },
                          name: { type: Type.STRING },
                          ownerRelation: { type: Type.STRING },
                          assetClass: { type: Type.STRING },
                          verdict: {
                            type: Type.STRING,
                            enum: [
                              'STRONG_HOLD',
                              'ACCUMULATE',
                              'HOLD',
                              'TRIM_REBALANCE',
                              'REVIEW_EXIT',
                            ],
                          },
                          portfolioRole: { type: Type.STRING },
                          sipGuidance: { type: Type.STRING },
                          analysis: { type: Type.STRING },
                          recommendedAction: { type: Type.STRING },
                        },
                        required: [
                          'holdingId',
                          'symbol',
                          'name',
                          'ownerRelation',
                          'assetClass',
                          'verdict',
                          'portfolioRole',
                          'sipGuidance',
                          'analysis',
                          'recommendedAction',
                        ],
                      },
                    },
                  },
                  required: ['items'],
                },
              },
            }),
          );
          if (backfillResp.text) {
            const bfParsed = JSON.parse(backfillResp.text) as {
              items?: Array<Record<string, unknown>>;
            };
            for (const item of bfParsed.items || []) {
              const hid = String(item.holdingId || '').trim();
              if (hid) matchedById.set(hid, item);
            }
          }
        } catch {
          // Proceed cleanly with whatever matched items exist
        }
      }

      const normalizedHoldingAnalyses = inputHoldings.slice(0, 200).map((h) => {
        const hid = String(h.id || '');
        const found = matchedById.get(hid) || {};
        const rawVerdict = String(found.verdict || 'HOLD').toUpperCase();
        const verdict = VALID_VERDICTS.has(rawVerdict) ? rawVerdict : 'HOLD';
        const sipAmt = Number(h.monthlySipAmount ?? h.sipAmount ?? 0);
        return {
          holdingId: hid.slice(0, 128),
          symbol: String(found.symbol || h.symbol || 'ASSET').slice(0, 40),
          name: String(found.name || h.name || 'Holding').slice(0, 160),
          ownerRelation: String(found.ownerRelation || h.ownerRelation || 'Self').slice(0, 40),
          assetClass: String(found.assetClass || h.assetClass || 'OTHER').slice(0, 40),
          verdict,
          portfolioRole: String(found.portfolioRole || 'Core Allocation').slice(0, 80),
          sipGuidance: String(
            found.sipGuidance ||
              (sipAmt > 0 ? `Maintain ${h.currency || 'INR'} ${sipAmt}/mo SIP` : 'No active SIP'),
          ).slice(0, 200),
          analysis: String(
            found.analysis ||
              `Held under ${h.ownerRelation || 'Self'} in ${h.geography || 'INDIA'} (${h.assetClass || 'OTHER'}). Review alignment against your current life horizon and rebalancing targets.`,
          ).slice(0, 800),
          recommendedAction: String(
            found.recommendedAction || 'Hold and monitor against quarterly allocation targets.',
          ).slice(0, 400),
        };
      });

      const groundingSources = extractGroundingSources(response).map((s) => `${s.title} | ${s.uri}`);
      const sources = (groundingSources.length > 0 ? groundingSources : benchmarkSources).slice(0, 8);

      res.json({
        generatedDate: parsed.generatedDate || todayDate,
        lifeContextSnapshot,
        summary: (parsed.summary || '').slice(0, 1950),
        indiaOutlook: (parsed.indiaOutlook || '').slice(0, 2950),
        usOutlook: (parsed.usOutlook || '').slice(0, 2950),
        globalOutlook: (parsed.globalOutlook || '').slice(0, 2950),
        indiaActions: (parsed.indiaActions || []).slice(0, 8).map((a) => String(a).slice(0, 380)),
        usActions: (parsed.usActions || []).slice(0, 8).map((a) => String(a).slice(0, 380)),
        globalActions: (parsed.globalActions || []).slice(0, 8).map((a) => String(a).slice(0, 380)),
        holdingAnalyses: normalizedHoldingAnalyses,
        sources: sources.slice(0, 8),
      });
    } catch (err) {
      const info = getHttpErrorInfo(err);
      if (!info.isQuota) {
        console.error('Recommendations error:', info.message);
      }
      res.status(info.status).json({ error: info.message });
    }
  });

  // 4. Interactive Portfolio & Life-Status Gemini Chat LLM (Multi-Turn + Live Market Context)
  app.post('/api/portfolio/chat', async (req: Request, res: Response) => {
    try {
      const {
        messages,
        holdings,
        summaryMetrics,
        baseCurrency,
        lifeProfile,
        latestRecommendationSummary,
      } = req.body as {
        messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
        holdings?: Array<Record<string, unknown>>;
        summaryMetrics?: Record<string, unknown>;
        baseCurrency?: string;
        lifeProfile?: Record<string, unknown> | null;
        latestRecommendationSummary?: string;
      };

      const chatMessages = Array.isArray(messages) ? messages.slice(-14) : [];
      if (chatMessages.length === 0) {
        res.status(400).json({ error: 'Please enter a message or question.' });
        return;
      }

      const ai = getGeminiClient();
      const todayDate = new Date().toISOString().slice(0, 10);

      const quickBenchmarks = await Promise.all(
        [
          { symbol: '^NSEI', label: 'Nifty 50' },
          { symbol: '^GSPC', label: 'S&P 500' },
          { symbol: '^TNX', label: 'US 10Y Yield' },
          { symbol: 'GC=F', label: 'Gold' },
          { symbol: 'INR=X', label: 'USD/INR' },
        ].map(async (b) => {
          const q = await fetchYahooQuote(b.symbol);
          return q ? `${b.label}: ${q.price}` : null;
        }),
      );
      const benchmarkLine = quickBenchmarks.filter(Boolean).join(' | ');

      const systemInstruction = `You are Gemini Chat LLM integrated into ArthaLedger, chatting directly with the investor. Today's date is ${todayDate}.
You have complete visibility into their real portfolio holdings (stocks, mutual funds, NPS, EPF, bonds, REITs, InvITs), family owner assignments (Self, Spouse, Son, Daughter, Parent, HUF, Joint), monthly SIPs, valuations, P&L, their saved Investor & Family Life Status, and live market benchmarks (${benchmarkLine || 'Live benchmarks unavailable'}).

Your responsibilities in this chat:
1. Answer any question clearly and quantitatively using their actual holdings, valuations, P&L, and SIPs. Never invent numbers.
2. Proactively ask 2–3 sharp, practical clarifying questions in "followUpQuestions" (and weave the most important 1–2 questions naturally at the end of your reply) whenever details are missing or helpful—such as upcoming family goals, spouse's risk tolerance, child education years, home loan EMIs, emergency cushion, or what-if SIP changes.
3. If the user's latest message shares ANY concrete facts about their or their family's life status (e.g., age, target retirement age, marital/family stage, dependents count, children's ages, risk appetite, job/income stability, emergency fund months, monthly expenses, loans/liabilities, goals, tax slab, or insurance), extract those updated fields cleanly into "suggestedProfilePatch" and write a brief 1-line "suggestedProfileSummary" describing what was captured so the user can save it to their profile in one click. If no new life facts were mentioned, leave suggestedProfileSummary as "" and suggestedProfilePatch as null.
4. RECORD CORRECTIONS: If the user explicitly asks to correct, fix, update, add, or remove values in their portfolio holding records (e.g., correcting quantity, average buy cost, current price/NAV/corpus value, monthly SIP amount, SIP day, coupon rate, owner relation like Spouse/Son/Daughter, holder name, maturity date, symbol, name, asset class, or adding/removing a holding), emit exact structured entries in "suggestedHoldingOperations" and a concise 1-line "suggestedRecordSummary".
   - For 'UPDATE' or 'DELETE', ALWAYS set "holdingId" to the exact "id" string from Current Holdings below, and populate EVERY changed field mentioned by the user (for example, if both quantity and avgCost change, set BOTH fields; leave only genuinely unchanged fields null). Notice EPF/NPS corpus entries often use quantity=1 with avgCost=invested corpus and currentPrice=current balance.
   - For 'ADD', omit/null "holdingId" and provide name, symbol, assetClass, geography, currency, quantity, avgCost, currentPrice (plus any SIP or ownerRelation mentioned).
   - IMPORTANT: Do NOT emit "suggestedHoldingOperations" for general market recommendations or advice—ONLY emit it when the user states actual record data is wrong or asks to change/add/delete a record. Otherwise leave "suggestedHoldingOperations" empty ([]) and "suggestedRecordSummary" as "".

Base Currency: ${baseCurrency || 'INR'}
Saved Investor & Family Life Status:
${JSON.stringify(lifeProfile || { status: 'Not filled yet' })}

Portfolio Summary Metrics:
${JSON.stringify(summaryMetrics || {})}

Current Holdings (${Array.isArray(holdings) ? holdings.length : 0} items):
${JSON.stringify(Array.isArray(holdings) ? holdings.slice(0, 120) : [])}
${latestRecommendationSummary ? `\nLatest Strategy Summary:\n${latestRecommendationSummary.slice(0, 800)}` : ''}`;

      const priorHistory = chatMessages.slice(0, -1).map((m) => ({
        role: m.role === 'assistant' ? ('model' as const) : ('user' as const),
        parts: [{ text: String(m.content || '').slice(0, 3000) }],
      }));
      const latestUserMessage = String(
        chatMessages[chatMessages.length - 1]?.content || '',
      ).slice(0, 3000);

      const chat = ai.chats.create({
        model: 'gemini-4-hydrogen',
        history: priorHistory,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              reply: {
                type: Type.STRING,
                description:
                  'Conversational Gemini Chat LLM response referencing actual portfolio holdings, valuations, family members, any prepared record corrections, and clarifying questions.',
              },
                followUpQuestions: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: '2-3 concise questions or prompts the user can answer or click next.',
                },
                suggestedProfileSummary: {
                  type: Type.STRING,
                  description:
                    'Short 1-line summary of newly shared life-status inputs to save, or empty string if none.',
                },
                suggestedProfilePatch: {
                  type: Type.OBJECT,
                  nullable: true,
                  properties: {
                    investorAge: { type: Type.INTEGER, nullable: true },
                    retirementTargetAge: { type: Type.INTEGER, nullable: true },
                    maritalStatus: {
                      type: Type.STRING,
                      enum: ['Single', 'Married', 'Married with Kids', 'Empty Nester', 'Retired'],
                      nullable: true,
                    },
                    dependentsCount: { type: Type.INTEGER, nullable: true },
                    childrenAges: { type: Type.STRING, nullable: true },
                    riskAppetite: {
                      type: Type.STRING,
                      enum: ['Conservative', 'Moderate', 'Balanced Growth', 'Aggressive'],
                      nullable: true,
                    },
                    employmentStability: {
                      type: Type.STRING,
                      enum: [
                        'Salaried Stable',
                        'Variable / Tech',
                        'Business / Self-Employed',
                        'Retired',
                      ],
                      nullable: true,
                    },
                    emergencyFundMonths: { type: Type.INTEGER, nullable: true },
                    monthlyHouseholdExpense: { type: Type.NUMBER, nullable: true },
                    majorLiabilities: { type: Type.STRING, nullable: true },
                    upcomingGoals: { type: Type.STRING, nullable: true },
                    taxResidencyAndBracket: { type: Type.STRING, nullable: true },
                    familyHealthAndInsurance: { type: Type.STRING, nullable: true },
                  },
                },
                suggestedRecordSummary: {
                  type: Type.STRING,
                  description:
                    'Short 1-line summary of requested portfolio holding corrections/additions/deletions, or empty string if none.',
                },
                suggestedHoldingOperations: {
                  type: Type.ARRAY,
                  nullable: true,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      operation: {
                        type: Type.STRING,
                        enum: ['UPDATE', 'ADD', 'DELETE'],
                      },
                      holdingId: { type: Type.STRING, nullable: true },
                      reason: { type: Type.STRING },
                      name: { type: Type.STRING, nullable: true },
                      symbol: { type: Type.STRING, nullable: true },
                      assetClass: {
                        type: Type.STRING,
                        enum: [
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
                        ],
                        nullable: true,
                      },
                      geography: {
                        type: Type.STRING,
                        enum: ['INDIA', 'US', 'GLOBAL'],
                        nullable: true,
                      },
                      currency: {
                        type: Type.STRING,
                        enum: ['INR', 'USD'],
                        nullable: true,
                      },
                      exchange: { type: Type.STRING, nullable: true },
                      quantity: { type: Type.NUMBER, nullable: true },
                      avgCost: { type: Type.NUMBER, nullable: true },
                      currentPrice: { type: Type.NUMBER, nullable: true },
                      previousClose: { type: Type.NUMBER, nullable: true },
                      couponRate: { type: Type.NUMBER, nullable: true },
                      sipAmount: { type: Type.NUMBER, nullable: true },
                      sipDay: { type: Type.INTEGER, nullable: true },
                      ownerRelation: {
                        type: Type.STRING,
                        enum: [
                          'Self',
                          'Spouse',
                          'Son',
                          'Daughter',
                          'Parent',
                          'HUF',
                          'Joint',
                          'Other',
                        ],
                        nullable: true,
                      },
                      holderName: { type: Type.STRING, nullable: true },
                      maturityDate: { type: Type.STRING, nullable: true },
                      notes: { type: Type.STRING, nullable: true },
                    },
                    required: ['operation', 'reason'],
                  },
                },
              },
              required: [
                'reply',
                'followUpQuestions',
                'suggestedProfileSummary',
                'suggestedRecordSummary',
              ],
            },
          },
      });

      const response = await callGeminiWithRetry(() =>
        chat.sendMessage({
          message: latestUserMessage,
        }),
      );

      const rawText = response.text;
      if (!rawText) {
        throw new Error('Empty response from Gemini Chat LLM.');
      }

      const parsed = JSON.parse(rawText) as {
        reply?: string;
        followUpQuestions?: string[];
        suggestedProfileSummary?: string;
        suggestedProfilePatch?: Record<string, unknown> | null;
        suggestedRecordSummary?: string;
        suggestedHoldingOperations?: Array<Record<string, unknown>> | null;
      };

      // Strip null/empty values from suggestedProfilePatch
      let cleanPatch: Record<string, unknown> | null = null;
      if (parsed.suggestedProfilePatch && typeof parsed.suggestedProfilePatch === 'object') {
        const filtered: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(parsed.suggestedProfilePatch)) {
          if (v !== null && v !== undefined && v !== '') {
            filtered[k] = v;
          }
        }
        if (Object.keys(filtered).length > 0) {
          cleanPatch = filtered;
        }
      }

      // Normalize and verify suggestedHoldingOperations against caller's actual holdings
      const holdingList = Array.isArray(holdings) ? holdings : [];
      const holdingById = new Map(holdingList.map((h) => [String(h.id || ''), h]));
      const holdingBySymbol = new Map(
        holdingList.map((h) => [String(h.symbol || '').toUpperCase(), h]),
      );

      const VALID_ASSET_CLASSES = new Set([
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
      ]);
      const VALID_GEOGRAPHIES = new Set(['INDIA', 'US', 'GLOBAL']);
      const VALID_CURRENCIES = new Set(['INR', 'USD']);
      const VALID_RELATIONS = new Set([
        'Self',
        'Spouse',
        'Son',
        'Daughter',
        'Parent',
        'HUF',
        'Joint',
        'Other',
      ]);

      const cleanOperations: Array<Record<string, unknown>> = [];
      for (const rawOp of parsed.suggestedHoldingOperations || []) {
        if (!rawOp || typeof rawOp !== 'object') continue;
        const opType = String(rawOp.operation || '').toUpperCase();
        if (!['UPDATE', 'ADD', 'DELETE'].includes(opType)) continue;

        let resolvedHoldingId: string | undefined;
        if (opType === 'UPDATE' || opType === 'DELETE') {
          const candId = String(rawOp.holdingId || '').trim();
          const candSym = String(rawOp.symbol || '').trim().toUpperCase();
          if (candId && holdingById.has(candId)) {
            resolvedHoldingId = candId;
          } else if (candSym && holdingBySymbol.has(candSym)) {
            resolvedHoldingId = String(holdingBySymbol.get(candSym)?.id || '');
          }
          if (!resolvedHoldingId) continue;
        }

        const cleanedOp: Record<string, unknown> = {
          operation: opType,
          reason: String(rawOp.reason || `${opType} holding record`).slice(0, 240),
        };
        if (resolvedHoldingId) {
          cleanedOp.holdingId = resolvedHoldingId;
        }

        if (typeof rawOp.name === 'string' && rawOp.name.trim()) {
          cleanedOp.name = rawOp.name.trim().slice(0, 160);
        }
        if (typeof rawOp.symbol === 'string' && rawOp.symbol.trim()) {
          cleanedOp.symbol = rawOp.symbol.trim().toUpperCase().slice(0, 40);
        }
        if (typeof rawOp.assetClass === 'string' && VALID_ASSET_CLASSES.has(rawOp.assetClass)) {
          cleanedOp.assetClass = rawOp.assetClass;
        }
        if (typeof rawOp.geography === 'string' && VALID_GEOGRAPHIES.has(rawOp.geography)) {
          cleanedOp.geography = rawOp.geography;
        }
        if (typeof rawOp.currency === 'string' && VALID_CURRENCIES.has(rawOp.currency)) {
          cleanedOp.currency = rawOp.currency;
        }
        if (typeof rawOp.exchange === 'string' && rawOp.exchange.trim()) {
          cleanedOp.exchange = rawOp.exchange.trim().slice(0, 40);
        }
        for (const numKey of ['quantity', 'avgCost', 'currentPrice', 'previousClose', 'sipAmount']) {
          const val = rawOp[numKey];
          if (val !== null && val !== undefined && val !== '' && Number.isFinite(Number(val))) {
            cleanedOp[numKey] = Math.max(0, Number(val));
          }
        }
        if (rawOp.couponRate !== null && rawOp.couponRate !== undefined && rawOp.couponRate !== '' && Number.isFinite(Number(rawOp.couponRate))) {
          cleanedOp.couponRate = Math.min(100, Math.max(0, Number(rawOp.couponRate)));
        }
        if (rawOp.sipDay !== null && rawOp.sipDay !== undefined && rawOp.sipDay !== '' && Number.isFinite(Number(rawOp.sipDay))) {
          cleanedOp.sipDay = Math.min(31, Math.max(0, Math.round(Number(rawOp.sipDay))));
        }
        if (typeof rawOp.ownerRelation === 'string' && VALID_RELATIONS.has(rawOp.ownerRelation)) {
          cleanedOp.ownerRelation = rawOp.ownerRelation;
        }
        if (typeof rawOp.holderName === 'string' && rawOp.holderName.trim()) {
          cleanedOp.holderName = rawOp.holderName.trim().slice(0, 80);
        }
        if (typeof rawOp.maturityDate === 'string' && rawOp.maturityDate.trim()) {
          cleanedOp.maturityDate = rawOp.maturityDate.trim().slice(0, 20);
        }
        if (typeof rawOp.notes === 'string' && rawOp.notes.trim()) {
          cleanedOp.notes = rawOp.notes.trim().slice(0, 400);
        }

        if (opType === 'ADD' && (!cleanedOp.name || !cleanedOp.symbol)) {
          continue;
        }
        if (opType === 'UPDATE') {
          const mutableKeys = Object.keys(cleanedOp).filter(
            (k) => k !== 'operation' && k !== 'holdingId' && k !== 'reason',
          );
          if (mutableKeys.length === 0) continue;
        }

        cleanOperations.push(cleanedOp);
        if (cleanOperations.length >= 20) break;
      }

      const fallbackRecordSummary =
        cleanOperations.length > 0
          ? cleanOperations.map((op) => String(op.reason)).join('; ').slice(0, 380)
          : '';

      res.json({
        reply: String(parsed.reply || '').slice(0, 3900),
        followUpQuestions: (parsed.followUpQuestions || [])
          .slice(0, 4)
          .map((q) => String(q).slice(0, 350)),
        suggestedProfileSummary: cleanPatch
          ? String(parsed.suggestedProfileSummary || 'Life status details detected').slice(0, 380)
          : '',
        suggestedProfilePatch: cleanPatch,
        suggestedRecordSummary:
          cleanOperations.length > 0
            ? String(parsed.suggestedRecordSummary || fallbackRecordSummary).slice(0, 380)
            : '',
        suggestedHoldingOperations: cleanOperations,
      });
    } catch (err) {
      const info = getHttpErrorInfo(err);
      if (!info.isQuota) {
        console.error('Gemini Chat LLM error:', info.message);
      }
      res.status(info.status).json({ error: info.message });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ArthaLedger server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
