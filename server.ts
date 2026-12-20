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
  notes?: string;
}

function formatEpochDate(epochSec: number, isIndianTicker: boolean): string | undefined {
  if (!Number.isFinite(epochSec) || epochSec <= 0) return undefined;
  const d = new Date(epochSec * 1000);
  if (Number.isNaN(d.getTime())) return undefined;
  if (isIndianTicker) {
    // Shift UTC by +05:30 to get IST calendar date
    return new Date(d.getTime() + 19800 * 1000).toISOString().slice(0, 10);
  }
  return d.toISOString().slice(0, 10);
}

async function fetchYahooQuote(
  symbol: string,
): Promise<{ price: number; prevClose: number; isStaleMeta: boolean; priceDate?: string } | null> {
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`;
      const resp = await fetch(url, {
        cache: 'no-store',
        headers: {
          'User-Agent': 'Mozilla/5.0',
          'Cache-Control': 'no-cache',
        },
        signal: AbortSignal.timeout(6000),
      });
      if (!resp.ok) continue;
      const data = (await resp.json()) as {
        chart?: {
          result?: Array<{
            meta?: {
              regularMarketPrice?: number;
              regularMarketTime?: number;
              chartPreviousClose?: number;
              previousClose?: number;
            };
            timestamp?: number[];
            indicators?: {
              quote?: Array<{ close?: Array<number | null> }>;
            };
          }>;
        };
      };
      const result = data.chart?.result?.[0];
      const metaPrice = result?.meta?.regularMarketPrice;
      const regTime = result?.meta?.regularMarketTime ?? 0;
      const timestamps = result?.timestamp ?? [];
      const rawCloses = result?.indicators?.quote?.[0]?.close ?? [];

      const bars: Array<{ t: number; close: number }> = [];
      for (let i = 0; i < rawCloses.length; i++) {
        const c = rawCloses[i];
        const t = timestamps[i] ?? 0;
        if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
          bars.push({ t, close: c });
        }
      }

      const lastBarTime =
        timestamps.length > 0
          ? timestamps[timestamps.length - 1]
          : bars.length > 0
            ? bars[bars.length - 1].t
            : 0;

      const isStaleMeta =
        regTime > 0 && lastBarTime > 0 && lastBarTime - regTime > 86400 * 3;

      const price =
        isStaleMeta && bars.length > 0
          ? bars[bars.length - 1].close
          : metaPrice;

      if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
        continue;
      }

      let prevClose: number | undefined;
      if (!isStaleMeta && typeof result?.meta?.previousClose === 'number' && result.meta.previousClose > 0) {
        prevClose = result.meta.previousClose;
      } else if (bars.length > 0) {
        const lastBar = bars[bars.length - 1];
        const lastBarIsCurrentSession =
          isStaleMeta ||
          regTime === 0 ||
          lastBar.t === 0 ||
          Math.abs(regTime - lastBar.t) < 20 * 3600;
        if (lastBarIsCurrentSession) {
          prevClose = bars.length >= 2 ? bars[bars.length - 2].close : undefined;
        } else {
          prevClose = lastBar.close;
        }
      }

      if (prevClose === undefined || !Number.isFinite(prevClose) || prevClose <= 0) {
        prevClose = result?.meta?.chartPreviousClose ?? price;
      }

      const quoteEpoch = isStaleMeta ? lastBarTime : regTime || lastBarTime;
      const priceDate = formatEpochDate(quoteEpoch, /\.(NS|BO)$/i.test(symbol));

      return {
        price: Number(price.toFixed(4)),
        prevClose: Number(prevClose.toFixed(4)),
        isStaleMeta,
        priceDate,
      };
    } catch {
      // Try secondary Yahoo host
    }
  }
  return null;
}

function normalizeHoldingSymbol(rawInput: string): {
  cleaned: string;
  explicitIndianExchange: 'NS' | 'BO' | null;
} {
  let s = rawInput.trim().toUpperCase();
  let explicitIndianExchange: 'NS' | 'BO' | null = null;

  if (/^(NSE|NSI):/.test(s)) {
    explicitIndianExchange = 'NS';
    s = s.replace(/^(NSE|NSI):/, '');
  } else if (/^(BSE|BOM):/.test(s)) {
    explicitIndianExchange = 'BO';
    s = s.replace(/^(BSE|BOM):/, '');
  } else if (/^(NASDAQ|NYSE|NYSEARCA|AMEX|LSE):/.test(s)) {
    s = s.replace(/^(NASDAQ|NYSE|NYSEARCA|AMEX|LSE):/, '');
  }

  s = s.trim();
  if (/\.NSE$/i.test(s)) {
    s = s.replace(/\.NSE$/i, '.NS');
    explicitIndianExchange = 'NS';
  } else if (/\.BSE$/i.test(s)) {
    s = s.replace(/\.BSE$/i, '.BO');
    explicitIndianExchange = 'BO';
  } else if (/\.NS$/i.test(s)) {
    explicitIndianExchange = 'NS';
  } else if (/\.BO$/i.test(s)) {
    explicitIndianExchange = 'BO';
  }

  return { cleaned: s, explicitIndianExchange };
}

async function searchYahooCandidateSymbols(
  queryText: string,
  isIndian: boolean,
): Promise<string[]> {
  try {
    const q = queryText.trim();
    if (q.length < 2) return [];
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=6&newsCount=0`;
    const resp = await fetch(url, {
      cache: 'no-store',
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return [];
    const data = (await resp.json()) as {
      quotes?: Array<{ symbol?: string; exchange?: string; quoteType?: string }>;
    };
    const quotes = Array.isArray(data.quotes) ? data.quotes : [];
    const filtered = quotes
      .filter((item) => typeof item.symbol === 'string' && item.symbol.trim().length > 0)
      .filter((item) => {
        if (!isIndian) return true;
        const sym = item.symbol!.toUpperCase();
        const exch = (item.exchange || '').toUpperCase();
        return sym.endsWith('.NS') || sym.endsWith('.BO') || exch === 'NSI' || exch === 'BSE';
      });

    filtered.sort((a, b) => {
      const aNs = a.symbol!.toUpperCase().endsWith('.NS') ? 0 : a.symbol!.toUpperCase().endsWith('.BO') ? 1 : 2;
      const bNs = b.symbol!.toUpperCase().endsWith('.NS') ? 0 : b.symbol!.toUpperCase().endsWith('.BO') ? 1 : 2;
      return aNs - bNs;
    });

    return filtered.map((item) => item.symbol!.trim().toUpperCase());
  } catch {
    return [];
  }
}

function isIndianHoldingSymbolOrMarket(h: HoldingSyncInput): boolean {
  const { explicitIndianExchange } = normalizeHoldingSymbol(h.symbol);
  return (
    explicitIndianExchange !== null ||
    h.geography === 'INDIA' ||
    h.currency === 'INR' ||
    ['IN_EQUITY', 'REIT', 'INVIT'].includes(h.assetClass) ||
    /\b(NSE|NSI|BSE|BOM)\b/i.test(h.exchange || '')
  );
}

function normalizeCompanyMatchText(text: string): string[] {
  return text
    .toLowerCase()
    .replaceAll('&', ' and ')
    .replace(/\b(ltd|limited|corp|corporation|inc|plc|india|trust|infrastructure)\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

function parseMoneycontrolDateToIso(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const isoMatch = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  return parseAmfiDateToIso(raw.split(/\s+/)[0] || '');
}

interface SgbHint {
  isSgb: boolean;
  shortCode: string | null; // e.g. SGBFEB29
  monthAbbr: string | null; // e.g. FEB
  year2: string | null; // e.g. 29
  searchQueries: string[];
}

function extractSgbHint(h: HoldingSyncInput, withoutSeries: string): SgbHint {
  const combined = `${withoutSeries} ${h.name || ''} ${h.notes || ''}`.toUpperCase();
  const isSgb =
    /^SGB/i.test(withoutSeries) || /\bSGB\b|SOVEREIGN\s+GOLD\s+BOND/i.test(combined);
  if (!isSgb) {
    return { isSgb: false, shortCode: null, monthAbbr: null, year2: null, searchQueries: [] };
  }

  const monthMap: Array<[RegExp, string]> = [
    [/\bJAN(?:UARY)?\b/, 'JAN'],
    [/\bFEB(?:RUARY)?\b/, 'FEB'],
    [/\bMAR(?:CH)?\b/, 'MAR'],
    [/\bAPR(?:IL)?\b/, 'APR'],
    [/\bMAY\b/, 'MAY'],
    [/\bJUN(?:E)?\b/, 'JUN'],
    [/\bJUL(?:Y)?\b/, 'JUL'],
    [/\bAUG(?:UST)?\b/, 'AUG'],
    [/\bSEP(?:T|TEMBER)?\b/, 'SEP'],
    [/\bOCT(?:OBER)?\b/, 'OCT'],
    [/\bNOV(?:EMBER)?\b/, 'NOV'],
    [/\bDEC(?:EMBER)?\b/, 'DEC'],
  ];

  let monthAbbr: string | null = null;
  let year2: string | null = null;

  const symMatch = withoutSeries.match(/^SGB([A-Z]{2,3})(\d{2})([IVX]*)$/);
  if (symMatch) {
    const rawMon = symMatch[1];
    year2 = symMatch[2];
    if (rawMon.length === 3) {
      monthAbbr = rawMon;
    } else {
      const found = monthMap.find(([, abbr]) => abbr.startsWith(rawMon));
      if (found) monthAbbr = found[1];
    }
  }

  if (!monthAbbr) {
    for (const [re, abbr] of monthMap) {
      if (re.test(combined)) {
        monthAbbr = abbr;
        break;
      }
    }
  }

  if (!year2) {
    const yr4 = combined.match(/\b20(2[4-9]|3[0-5])\b/);
    if (yr4) year2 = yr4[1];
    else {
      const yr2 = combined.match(/\b(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[-\s]*(2[4-9]|3[0-5])\b/);
      if (yr2) year2 = yr2[1];
    }
  }

  const shortCode = monthAbbr && year2 ? `SGB${monthAbbr}${year2}` : null;
  const searchQueries = Array.from(
    new Set(
      [
        withoutSeries,
        shortCode || '',
        monthAbbr && year2 ? `SGB ${monthAbbr} ${year2}` : '',
        !shortCode && year2 ? `Sovereign Gold Bond 20${year2}` : '',
      ]
        .map((s) => s.trim())
        .filter((s) => s.length >= 3),
    ),
  );

  return { isSgb: true, shortCode, monthAbbr, year2, searchQueries };
}

async function fetchMoneycontrolQuote(
  h: HoldingSyncInput,
): Promise<{ price: number; prevClose: number; tickerUsed: string; priceDate?: string } | null> {
  try {
    const { cleaned: rawSym, explicitIndianExchange } = normalizeHoldingSymbol(h.symbol);
    const baseSym = rawSym.replace(/\.(NS|BO)$/i, '');
    const withoutSeries = baseSym.replace(/-(EQ|BE|BZ|SM|ST|BL|IL|GB|GS|SG)$/i, '');
    const isBseCode = /^\d{5,6}$/.test(withoutSeries);
    const preferBoFirst =
      explicitIndianExchange === 'BO' || /\b(BSE|BOM)\b/i.test(h.exchange || '') || isBseCode;
    const sgbHint = extractSgbHint(h, withoutSeries);

    const searchQueries = Array.from(
      new Set(
        [
          withoutSeries,
          ...sgbHint.searchQueries,
          h.assetClass === 'BOND' && !sgbHint.isSgb ? '' : (h.name || '').trim(),
        ]
          .map((q) => q.trim())
          .filter((q) => q.length >= 2),
      ),
    );

    const candidateScIds: Array<{ scId: string; matchedName: string; exactTagMatch: boolean }> = [];
    const seenSc = new Set<string>();
    const nameTokens = normalizeCompanyMatchText(h.name || '');

    for (const q of searchQueries) {
      const searchUrl = `https://www.moneycontrol.com/mccode/common/autosuggestion_solr.php?classic=true&query=${encodeURIComponent(q)}&type=1&format=json`;
      const resp = await fetch(searchUrl, {
        cache: 'no-store',
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(5000),
      });
      if (!resp.ok) continue;
      const items = (await resp.json()) as Array<{
        sc_id?: string;
        name?: string;
        pdt_dis_nm?: string;
      }>;
      if (!Array.isArray(items)) continue;

      for (const item of items.slice(0, 6)) {
        const scId = (item.sc_id || '').trim();
        if (!scId || seenSc.has(scId)) continue;
        const spanText = (item.pdt_dis_nm || '').match(/<span>(.*?)<\/span>/i)?.[1] || '';
        const tags = spanText
          .split(',')
          .map((t) => t.trim().toUpperCase())
          .filter(Boolean);

        const sgbTrancheMatch =
          sgbHint.isSgb &&
          tags.some((tag) => {
            if (!/^SGB[A-Z]{2,3}\d{2}[IVX]*$/.test(tag)) return false;
            if (sgbHint.shortCode && tag.startsWith(sgbHint.shortCode)) {
              return /^[IVX]*$/.test(tag.slice(sgbHint.shortCode.length));
            }
            if (sgbHint.monthAbbr && sgbHint.year2) {
              return (
                tag.startsWith(`SGB${sgbHint.monthAbbr.slice(0, 2)}`) &&
                tag.includes(sgbHint.year2)
              );
            }
            return false;
          });

        const sgbNameYearMatch =
          sgbHint.isSgb &&
          Boolean(sgbHint.year2) &&
          /SOVEREIGN\s+GOLD/i.test(item.name || '') &&
          new RegExp(`\\b20${sgbHint.year2}\\b`).test(item.name || '') &&
          (!sgbHint.monthAbbr || new RegExp(`\\b${sgbHint.monthAbbr}\\b`, 'i').test(item.name || ''));

        const exactTagMatch =
          tags.includes(baseSym) ||
          tags.includes(withoutSeries) ||
          (h.symbol.trim().length === 12 && tags.includes(h.symbol.trim().toUpperCase())) ||
          sgbTrancheMatch;

        let nameMatch = sgbNameYearMatch;
        if (!exactTagMatch && !nameMatch && nameTokens.length > 0 && h.assetClass !== 'BOND') {
          const itemTokens = new Set(normalizeCompanyMatchText(item.name || ''));
          const hits = nameTokens.filter((t) => itemTokens.has(t)).length;
          const primaryHit = itemTokens.has(nameTokens[0]);
          nameMatch =
            primaryHit &&
            hits >= Math.min(2, nameTokens.length) &&
            hits / nameTokens.length >= 0.7;
        }

        if (exactTagMatch || nameMatch) {
          seenSc.add(scId);
          candidateScIds.push({ scId, matchedName: item.name || scId, exactTagMatch });
        }
      }
      if (candidateScIds.some((c) => c.exactTagMatch)) break;
    }

    // Prioritize exact symbol/ISIN matches over fuzzy name matches
    candidateScIds.sort((a, b) => Number(b.exactTagMatch) - Number(a.exactTagMatch));

    const exchanges: Array<'nse' | 'bse'> = preferBoFirst ? ['bse', 'nse'] : ['nse', 'bse'];
    for (const cand of candidateScIds.slice(0, 3)) {
      for (const ex of exchanges) {
        const priceUrl = `https://priceapi.moneycontrol.com/pricefeed/${ex}/equitycash/${encodeURIComponent(cand.scId)}`;
        const pResp = await fetch(priceUrl, {
          cache: 'no-store',
          headers: {
            'User-Agent': 'Mozilla/5.0',
            Referer: 'https://www.moneycontrol.com/',
          },
          signal: AbortSignal.timeout(5000),
        });
        if (!pResp.ok) continue;
        const pJson = (await pResp.json()) as {
          code?: string;
          data?: {
            pricecurrent?: string | number;
            priceprevclose?: string | number;
            lastupd?: string;
            NSEID?: string;
            BSEID?: string;
          };
        };
        const d = pJson?.data;
        if (!d) continue;
        const price = Number(d.pricecurrent);
        if (!Number.isFinite(price) || price <= 0) continue;

        const nseId = (d.NSEID || '').trim().toUpperCase();
        const bseId = (d.BSEID || '').trim().toUpperCase();
        if (
          !cand.exactTagMatch &&
          withoutSeries.length >= 2 &&
          !/^IN[EF][A-Z0-9]{9}$/.test(withoutSeries) &&
          nseId !== withoutSeries &&
          bseId !== withoutSeries
        ) {
          // Allow name match only if company name clearly aligns and user didn't pass a conflicting ticker
          const respNameTokens = new Set(normalizeCompanyMatchText(cand.matchedName));
          const hits = nameTokens.filter((t) => respNameTokens.has(t)).length;
          if (hits === 0) continue;
        }

        const rawPrev = Number(d.priceprevclose);
        const prevClose = Number.isFinite(rawPrev) && rawPrev > 0 ? rawPrev : price;
        const priceDate = parseMoneycontrolDateToIso(d.lastupd);
        const displayTicker = ex === 'nse' ? nseId || bseId || withoutSeries : bseId || nseId || withoutSeries;

        return {
          price: Number(price.toFixed(4)),
          prevClose: Number(prevClose.toFixed(4)),
          tickerUsed: `${ex.toUpperCase()}:${displayTicker} · Moneycontrol`,
          priceDate,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchGrowwPrevCloseFromChart(
  exchange: 'NSE' | 'BSE',
  scripCode: string,
  ltp: number,
  priceDate?: string,
): Promise<number | null> {
  try {
    const url = `https://groww.in/v1/api/charting_service/v2/chart/exchange/${exchange}/segment/CASH/${encodeURIComponent(scripCode)}/weekly?intervalInMinutes=1440`;
    const resp = await fetch(url, {
      cache: 'no-store',
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(4000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      candles?: Array<[number, number, number, number, number, number?]>;
    };
    const candles = Array.isArray(data.candles) ? data.candles : [];
    if (candles.length === 0) return null;

    const lastCandle = candles[candles.length - 1];
    const lastTs = Number(lastCandle?.[0]);
    const lastDate =
      Number.isFinite(lastTs) && lastTs > 0
        ? formatEpochDate(lastTs > 1e12 ? lastTs / 1000 : lastTs, true)
        : undefined;

    if (lastDate && priceDate && lastDate < priceDate) {
      const c = Number(lastCandle[4]);
      return Number.isFinite(c) && c > 0 ? c : null;
    }

    if (candles.length >= 2) {
      const prevCandleClose = Number(candles[candles.length - 2]?.[4]);
      if (Number.isFinite(prevCandleClose) && prevCandleClose > 0) {
        return prevCandleClose;
      }
    }

    const fallbackClose = Number(lastCandle?.[4]);
    if (Number.isFinite(fallbackClose) && fallbackClose > 0 && fallbackClose !== ltp) {
      return fallbackClose;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchGrowwOhlc(
  exchange: 'NSE' | 'BSE',
  scripCode: string,
  h: HoldingSyncInput,
): Promise<{
  price: number;
  prevClose: number;
  tickerUsed: string;
  priceDate?: string;
  hasLiveTrade: boolean;
} | null> {
  try {
    const url = `https://groww.in/v1/api/stocks_data/v1/accord_points/exchange/${exchange}/segment/CASH/latest_prices_ohlc/${encodeURIComponent(scripCode)}`;
    const resp = await fetch(url, {
      cache: 'no-store',
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return null;
    const d = (await resp.json()) as {
      ltp?: number;
      close?: number;
      dayChange?: number;
      lastTradeTime?: number | null;
      tsInMillis?: number | null;
      high?: number | null;
      low?: number | null;
      symbol?: string;
    };
    const ltp = Number(d.ltp);
    if (!Number.isFinite(ltp) || ltp <= 0) return null;

    const epoch = Number(d.lastTradeTime) || Number(d.tsInMillis) || 0;
    const hasLiveTrade = epoch > 0 || d.high !== null || d.low !== null;
    const priceDate = epoch > 0 ? formatEpochDate(epoch > 1e12 ? epoch / 1000 : epoch, true) : undefined;
    const dayChange = Number(d.dayChange);
    let prevClose = ltp;
    if (Number.isFinite(dayChange) && dayChange !== 0 && ltp - dayChange > 0) {
      prevClose = ltp - dayChange;
    } else if (Number.isFinite(Number(d.close)) && Number(d.close) > 0 && Number(d.close) !== ltp) {
      prevClose = Number(d.close);
    } else {
      if (hasLiveTrade) {
        const chartPrev = await fetchGrowwPrevCloseFromChart(exchange, scripCode, ltp, priceDate);
        if (chartPrev && chartPrev > 0) {
          prevClose = chartPrev;
        }
      }
      if (
        prevClose === ltp &&
        h.previousClose > 0 &&
        h.lastPriceDate &&
        priceDate &&
        h.lastPriceDate !== priceDate &&
        h.currentPrice > 0
      ) {
        prevClose = h.currentPrice;
      }
    }

    return {
      price: Number(ltp.toFixed(4)),
      prevClose: Number(prevClose.toFixed(4)),
      tickerUsed: `${exchange}:${scripCode} · Groww`,
      priceDate,
      hasLiveTrade,
    };
  } catch {
    return null;
  }
}

async function fetchGrowwQuote(
  h: HoldingSyncInput,
): Promise<{ price: number; prevClose: number; tickerUsed: string; priceDate?: string } | null> {
  try {
    const { cleaned: rawSym, explicitIndianExchange } = normalizeHoldingSymbol(h.symbol);
    const baseSym = rawSym.replace(/\.(NS|BO)$/i, '');
    const withoutSeries = baseSym.replace(/-(EQ|BE|BZ|SM|ST|BL|IL|GB|GS|SG)$/i, '');
    const isBseCode = /^\d{5,6}$/.test(withoutSeries);
    const preferBoFirst =
      explicitIndianExchange === 'BO' || /\b(BSE|BOM)\b/i.test(h.exchange || '') || isBseCode;
    const sgbHint = extractSgbHint(h, withoutSeries);

    let staleDirectFallback: {
      price: number;
      prevClose: number;
      tickerUsed: string;
      priceDate?: string;
    } | null = null;

    if (!isBseCode && !/^IN[EF0][A-Z0-9]{9}$/.test(withoutSeries)) {
      const exOrder: Array<'NSE' | 'BSE'> = preferBoFirst ? ['BSE', 'NSE'] : ['NSE', 'BSE'];
      for (const ex of exOrder) {
        const direct = await fetchGrowwOhlc(ex, withoutSeries, h);
        if (!direct) continue;
        if (direct.hasLiveTrade) {
          return {
            price: direct.price,
            prevClose: direct.prevClose,
            tickerUsed: direct.tickerUsed,
            priceDate: direct.priceDate,
          };
        }
        if (!staleDirectFallback) {
          staleDirectFallback = {
            price: direct.price,
            prevClose: direct.prevClose,
            tickerUsed: direct.tickerUsed,
            priceDate: direct.priceDate,
          };
        }
      }
    }

    // Groww Search fallback for ISIN, BSE numeric scrip code, SGB short codes (e.g. SGBFEB29 -> SGBFEB29XI), or company name
    const searchQueries = Array.from(
      new Set(
        [withoutSeries, ...sgbHint.searchQueries, h.name?.trim() || '']
          .map((q) => q.trim())
          .filter((q) => q.length >= 2),
      ),
    );

    for (const query of searchQueries) {
      const sResp = await fetch(
        `https://groww.in/v1/api/search/v3/query/global/st_p_query?page=0&query=${encodeURIComponent(query)}&size=6&web=true`,
        {
          cache: 'no-store',
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(5000),
        },
      );
      if (!sResp.ok) continue;
      const sJson = (await sResp.json()) as {
        data?: {
          content?: Array<{
            nse_scrip_code?: string;
            bse_scrip_code?: string;
            isin?: string;
            title?: string;
            entity_type?: string;
          }>;
        };
      };
      const items = sJson?.data?.content ?? [];
      for (const item of items) {
        if (item.entity_type && item.entity_type !== 'Stocks') continue;
        const nseCode = (item.nse_scrip_code || '').trim().toUpperCase();
        const bseCode = (item.bse_scrip_code || '').trim().toUpperCase().replace(/,/g, '');
        const isin = (item.isin || '').trim().toUpperCase();
        const titleUpper = (item.title || '').trim().toUpperCase();

        const sgbMatch =
          sgbHint.isSgb &&
          ((sgbHint.shortCode && (titleUpper === sgbHint.shortCode || nseCode.startsWith(sgbHint.shortCode))) ||
            titleUpper === withoutSeries ||
            (sgbHint.monthAbbr &&
              sgbHint.year2 &&
              nseCode.startsWith(`SGB${sgbHint.monthAbbr.slice(0, 2)}`) &&
              nseCode.includes(sgbHint.year2)));

        const exactMatch =
          nseCode === withoutSeries ||
          bseCode === withoutSeries ||
          isin === h.symbol.trim().toUpperCase() ||
          sgbMatch;
        if (!exactMatch) continue;

        const tryExchange = async (ex: 'NSE' | 'BSE', code: string) => {
          const q = await fetchGrowwOhlc(ex, code, h);
          if (!q) return null;
          if (q.hasLiveTrade) {
            return {
              price: q.price,
              prevClose: q.prevClose,
              tickerUsed: q.tickerUsed,
              priceDate: q.priceDate,
            };
          }
          if (!staleDirectFallback) {
            staleDirectFallback = {
              price: q.price,
              prevClose: q.prevClose,
              tickerUsed: q.tickerUsed,
              priceDate: q.priceDate,
            };
          }
          return null;
        };

        if (preferBoFirst && bseCode) {
          const qBse = await tryExchange('BSE', bseCode);
          if (qBse) return qBse;
        }
        if (nseCode) {
          const qNse = await tryExchange('NSE', nseCode);
          if (qNse) return qNse;
        }
        if (bseCode) {
          const qBse = await tryExchange('BSE', bseCode);
          if (qBse) return qBse;
        }
      }
    }
    return staleDirectFallback;
  } catch {
    return null;
  }
}

async function fetchIndianMarketQuote(
  h: HoldingSyncInput,
): Promise<{ price: number; prevClose: number; tickerUsed: string; priceDate?: string } | null> {
  const groww = await fetchGrowwQuote(h);
  if (groww) return groww;
  const mc = await fetchMoneycontrolQuote(h);
  if (mc) return mc;
  return null;
}

async function fetchQuoteForHolding(
  h: HoldingSyncInput,
): Promise<{ price: number; prevClose: number; tickerUsed: string; priceDate?: string } | null> {
  if (isIndianHoldingSymbolOrMarket(h)) {
    const indianQuote = await fetchIndianMarketQuote(h);
    if (indianQuote) return indianQuote;
  }
  return fetchYahooQuoteForHolding(h);
}

async function fetchYahooQuoteForHolding(
  h: HoldingSyncInput,
): Promise<{ price: number; prevClose: number; tickerUsed: string; priceDate?: string } | null> {
  const { cleaned: rawSym, explicitIndianExchange } = normalizeHoldingSymbol(h.symbol);
  if (!rawSym) return null;

  const baseSym = rawSym.replace(/\.(NS|BO)$/i, '');
  const withoutSeries = baseSym.replace(/-(EQ|BE|BZ|SM|ST|BL|IL|GB|GS|SG)$/i, '');
  const isIndian =
    explicitIndianExchange !== null ||
    h.geography === 'INDIA' ||
    h.currency === 'INR' ||
    ['IN_EQUITY', 'REIT', 'INVIT'].includes(h.assetClass) ||
    /\b(NSE|NSI|BSE)\b/i.test(h.exchange || '');
  const isReitOrInvit =
    ['REIT', 'INVIT'].includes(h.assetClass) ||
    /INDIGRID|EMBASSY|MINDSPACE|BIRET|NXST|NEXUS|PGINVIT|IRBINVIT|BROOKFIELD/i.test(
      `${rawSym} ${h.name || ''}`,
    );

  const candidates: string[] = [];
  const baseVariants = Array.from(
    new Set(
      [baseSym, withoutSeries]
        .map((v) => v.replace(/\s+/g, ''))
        .filter((v) => v.length > 0 && !/^IN[EF][A-Z0-9]{9}$/.test(v)),
    ),
  );

  if (isReitOrInvit && isIndian) {
    // Yahoo's .NS feed for Indian REITs/InvITs often freezes regularMarketPrice; .BO stays live
    if (/INDIAGRID|INDIGRID/.test(`${baseSym} ${(h.name || '').toUpperCase()}`)) {
      candidates.push('INDIGRID.BO', 'INDIGRID-IV.NS');
    }
    for (const v of baseVariants) {
      candidates.push(`${v}.BO`, `${v}.NS`, v);
    }
  } else if (rawSym.includes('.')) {
    candidates.push(rawSym);
    if (/\.NS$/i.test(rawSym)) {
      for (const v of baseVariants) candidates.push(`${v}.NS`, `${v}.BO`);
    } else if (/\.BO$/i.test(rawSym)) {
      for (const v of baseVariants) candidates.push(`${v}.BO`, `${v}.NS`);
    }
  } else if (isIndian) {
    const preferBoFirst = explicitIndianExchange === 'BO' || /\bBSE\b/i.test(h.exchange || '');
    for (const v of baseVariants) {
      if (preferBoFirst) {
        candidates.push(`${v}.BO`, `${v}.NS`, v);
      } else {
        candidates.push(`${v}.NS`, `${v}.BO`, v);
      }
    }
  } else {
    candidates.push(rawSym);
    if (withoutSeries !== rawSym) candidates.push(withoutSeries);
  }

  let staleFallback: {
    price: number;
    prevClose: number;
    tickerUsed: string;
    priceDate?: string;
  } | null = null;
  for (const ticker of Array.from(new Set(candidates))) {
    const quote = await fetchYahooQuote(ticker);
    if (!quote) continue;
    if (!quote.isStaleMeta) {
      return {
        price: quote.price,
        prevClose: quote.prevClose,
        tickerUsed: ticker,
        priceDate: quote.priceDate,
      };
    }
    if (!staleFallback) {
      staleFallback = {
        price: quote.price,
        prevClose: quote.prevClose,
        tickerUsed: ticker,
        priceDate: quote.priceDate,
      };
    }
  }

  // Fallback to Yahoo Finance Search by symbol / ISIN / company name when direct candidates miss
  const searchQueries = Array.from(
    new Set(
      [baseSym, h.name?.trim() || '']
        .map((q) => q.trim())
        .filter((q) => q.length >= 2),
    ),
  );
  for (const q of searchQueries) {
    const foundSymbols = await searchYahooCandidateSymbols(q, isIndian);
    for (const ticker of foundSymbols) {
      const quote = await fetchYahooQuote(ticker);
      if (!quote) continue;
      if (!quote.isStaleMeta) {
        return {
          price: quote.price,
          prevClose: quote.prevClose,
          tickerUsed: ticker,
          priceDate: quote.priceDate,
        };
      }
      if (!staleFallback) {
        staleFallback = {
          price: quote.price,
          prevClose: quote.prevClose,
          tickerUsed: ticker,
          priceDate: quote.priceDate,
        };
      }
    }
  }

  return staleFallback;
}

interface AmfiSchemeEntry {
  schemeCode: string;
  isinGrowth: string;
  isinReinv: string;
  schemeName: string;
  plan: string;
  option: string;
  fullName: string;
  nav: number;
  priceDate?: string;
  coreTokens: string[];
  isDirect: boolean;
  isRegular: boolean;
  isGrowth: boolean;
  isIdcw: boolean;
}

interface AmfiNavCatalog {
  fetchedAt: number;
  entries: AmfiSchemeEntry[];
  byCode: Map<string, AmfiSchemeEntry>;
  byIsin: Map<string, AmfiSchemeEntry>;
}

const MF_PLAN_STOP_WORDS = new Set([
  'direct',
  'regular',
  'plan',
  'growth',
  'idcw',
  'dividend',
  'payout',
  'reinvestment',
  'reinvest',
  'option',
  'opt',
  'mutual',
  'scheme',
  'the',
  'for',
  'in',
]);

function normalizeMfTextToTokens(input: string): string[] {
  const expanded = input
    .toLowerCase()
    .replaceAll('&', ' and ')
    .replace(/\(\s*dg\s*\)/g, ' direct growth ')
    .replace(/\(\s*g\s*\)|-\s*g\b/g, ' growth ')
    .replace(/\(\s*d\s*\)|-\s*d\b/g, ' direct ')
    .replace(/\boff[-\s]?shore\b/g, ' offshore ')
    .replace(/\bf\.?\s*o\.?\s*f\.?\b/g, ' fund of fund ')
    .replace(/\bfunds\b/g, 'fund')
    .replace(/\bmid[-\s]?cap/g, ' mid cap ')
    .replace(/\bsmall[-\s]?cap/g, ' small cap ')
    .replace(/\blarge[-\s]?cap/g, ' large cap ')
    .replace(/\bmulti[-\s]?cap/g, ' multi cap ')
    .replace(/\bflexi[-\s]?cap/g, ' flexi cap ')
    .replace(/\bmicro[-\s]?cap/g, ' micro cap ')
    .replace(/\bmulti[-\s]?asset/g, ' multi asset ')
    .replace(/\bbharat[-\s]?bond/g, ' bharat bond ')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/\btech\b/g, 'technology')
    .replace(/\beq\b/g, 'equity')
    .replace(/\bopps?\b/g, 'opportunities')
    .replace(/\bintl\b/g, 'international')
    .replace(/\binfra\b/g, 'infrastructure')
    .replace(/\bdir\b/g, 'direct')
    .replace(/\breg\b/g, 'regular')
    .replace(/\bgr\b/g, 'growth')
    .replace(/\bgovt\b/g, 'government')
    .replace(/[^a-z0-9\s]/g, ' ');

  return expanded
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function mfTokenMatchStrength(queryToken: string, candidateToken: string): number {
  if (queryToken === candidateToken) return 1;
  // Allow safe fuzzy matching for longer words with minor typos (e.g. "aribitate" -> "arbitrage")
  if (queryToken.length >= 5 && candidateToken.length >= 5) {
    if (queryToken[0] !== candidateToken[0]) return 0;
    const maxLen = Math.max(queryToken.length, candidateToken.length);
    if (Math.abs(queryToken.length - candidateToken.length) > 2) return 0;
    const dist = levenshteinDistance(queryToken, candidateToken);
    const maxAllowed = maxLen >= 8 ? 3 : maxLen >= 6 ? 2 : 1;
    if (dist <= maxAllowed) {
      return 1 - dist / maxLen;
    }
  }
  return 0;
}

const MF_DISTINCTIVE_EXTRA_QUALIFIERS = new Set([
  'omni',
  'fof',
  'income',
  'plus',
  'bonus',
  'institutional',
  'hybrid',
  'advantage',
  'aggressive',
  'conservative',
  'floating',
  'floater',
  'gilt',
  'overnight',
  'liquid',
  'ultra',
  'arbitrage',
  'retirement',
  'children',
  'child',
  'elss',
  'tax',
  'index',
  'nifty',
  'sensex',
  'gold',
  'silver',
  'commodities',
]);

function countMfFuzzyOverlap(
  queryTokens: string[],
  candidateTokens: string[],
): { matchedWeight: number; matchedCount: number; firstWordMatched: boolean; extraQualifierPenalty: number } {
  let matchedWeight = 0;
  let matchedCount = 0;
  let firstWordMatched = false;

  for (let qi = 0; qi < queryTokens.length; qi++) {
    const qt = queryTokens[qi];
    let best = 0;
    for (const ct of candidateTokens) {
      const s = mfTokenMatchStrength(qt, ct);
      if (s > best) best = s;
      if (best === 1) break;
    }
    if (best > 0) {
      matchedWeight += best;
      matchedCount++;
      if (qi === 0) firstWordMatched = true;
    }
  }

  let extraQualifierPenalty = 0;
  for (const ct of candidateTokens) {
    if (!MF_DISTINCTIVE_EXTRA_QUALIFIERS.has(ct)) continue;
    const inQuery = queryTokens.some((qt) => mfTokenMatchStrength(qt, ct) > 0);
    if (!inQuery) extraQualifierPenalty += 12;
  }

  return { matchedWeight, matchedCount, firstWordMatched, extraQualifierPenalty };
}

function isMfPriceDateStale(priceDate?: string): boolean {
  if (!priceDate) return false;
  const ms = Date.parse(priceDate);
  if (!Number.isFinite(ms)) return false;
  return Date.now() - ms > 30 * 86400 * 1000;
}

function parseAmfiDateToIso(rawDate: string): string | undefined {
  const m = rawDate.trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (m) {
    const months: Record<string, string> = {
      jan: '01',
      feb: '02',
      mar: '03',
      apr: '04',
      may: '05',
      jun: '06',
      jul: '07',
      aug: '08',
      sep: '09',
      oct: '10',
      nov: '11',
      dec: '12',
    };
    const mm = months[m[2].toLowerCase()];
    if (mm) return `${m[3]}-${mm}-${m[1].padStart(2, '0')}`;
  }
  const dmy = rawDate.trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return undefined;
}

let amfiCatalogCache: AmfiNavCatalog | null = null;
let amfiCatalogPromise: Promise<AmfiNavCatalog | null> | null = null;
const AMFI_CACHE_TTL_MS = 60 * 1000;

async function getAmfiCatalog(): Promise<AmfiNavCatalog | null> {
  if (amfiCatalogCache && Date.now() - amfiCatalogCache.fetchedAt < AMFI_CACHE_TTL_MS) {
    return amfiCatalogCache;
  }
  if (amfiCatalogPromise) return amfiCatalogPromise;

  amfiCatalogPromise = (async () => {
    try {
      const resp = await fetch('https://www.amfiindia.com/spages/NAVAll.txt', {
        cache: 'no-store',
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) return null;
      const text = await resp.text();
      const lines = text.split(/\r?\n/);

      const entries: AmfiSchemeEntry[] = [];
      const byCode = new Map<string, AmfiSchemeEntry>();
      const byIsin = new Map<string, AmfiSchemeEntry>();

      for (const rawLine of lines) {
        if (!rawLine.includes(';')) continue;
        const parts = rawLine.split(';').map((p) => p.trim());
        const schemeCode = parts[0];
        if (!/^\d{5,7}$/.test(schemeCode)) continue;

        let isinGrowth = '';
        let isinReinv = '';
        let schemeName = '';
        let plan = '';
        let option = '';
        let navStr = '';
        let dateStr = '';

        if (parts.length >= 8) {
          isinGrowth = parts[1];
          isinReinv = parts[2];
          schemeName = parts[3];
          plan = parts[4];
          option = parts[5];
          navStr = parts[6];
          dateStr = parts[7];
        } else if (parts.length >= 6) {
          isinGrowth = parts[1];
          isinReinv = parts[2];
          schemeName = parts[3];
          navStr = parts[4];
          dateStr = parts[5];
        } else {
          continue;
        }

        const nav = Number(navStr);
        if (!Number.isFinite(nav) || nav <= 0) continue;

        const fullName = [schemeName, plan, option].filter(Boolean).join(' - ');
        const allTokens = normalizeMfTextToTokens(`${schemeName} ${plan} ${option}`);
        const coreTokens = Array.from(
          new Set(
            normalizeMfTextToTokens(schemeName).filter(
              (t) => !MF_PLAN_STOP_WORDS.has(t),
            ),
          ),
        );
        const tokenSet = new Set(allTokens);

        const entry: AmfiSchemeEntry = {
          schemeCode,
          isinGrowth,
          isinReinv,
          schemeName,
          plan,
          option,
          fullName,
          nav: Number(nav.toFixed(4)),
          priceDate: parseAmfiDateToIso(dateStr),
          coreTokens,
          isDirect: tokenSet.has('direct'),
          isRegular: tokenSet.has('regular'),
          isGrowth: tokenSet.has('growth'),
          isIdcw: tokenSet.has('idcw') || tokenSet.has('dividend'),
        };

        entries.push(entry);
        byCode.set(schemeCode, entry);
        if (/^INF[A-Z0-9]{9}$/i.test(isinGrowth)) {
          byIsin.set(isinGrowth.toUpperCase(), entry);
        }
        if (/^INF[A-Z0-9]{9}$/i.test(isinReinv)) {
          byIsin.set(isinReinv.toUpperCase(), entry);
        }
      }

      if (entries.length === 0) return null;
      const catalog: AmfiNavCatalog = {
        fetchedAt: Date.now(),
        entries,
        byCode,
        byIsin,
      };
      amfiCatalogCache = catalog;
      return catalog;
    } catch {
      return null;
    } finally {
      amfiCatalogPromise = null;
    }
  })();

  return amfiCatalogPromise;
}

function findBestAmfiScheme(
  catalog: AmfiNavCatalog,
  h: HoldingSyncInput,
): AmfiSchemeEntry | null {
  const sym = h.symbol.trim().toUpperCase();
  if (/^\d{5,7}$/.test(sym) && catalog.byCode.has(sym)) {
    return catalog.byCode.get(sym)!;
  }

  // Check ISIN anywhere in symbol, notes, or name
  const isinMatches = `${h.symbol} ${h.notes || ''} ${h.name}`.toUpperCase().match(/\bINF[A-Z0-9]{9}\b/g);
  if (isinMatches) {
    for (const isin of isinMatches) {
      const hit = catalog.byIsin.get(isin);
      if (hit) return hit;
    }
  }

  const combinedMeta = `${h.name} ${h.symbol} ${h.notes || ''}`;
  const wantsRegular = /\b(regular|reg)\b/i.test(combinedMeta);
  const wantsIdcw = /\b(idcw|dividend|div)\b/i.test(combinedMeta);

  let queryTokens = Array.from(
    new Set(
      normalizeMfTextToTokens(h.name).filter((t) => !MF_PLAN_STOP_WORDS.has(t)),
    ),
  );
  const symTokens =
    h.symbol && !/^IN[EF][A-Z0-9]{9}$/i.test(sym) && !/^\d{5,7}$/.test(sym)
      ? Array.from(
          new Set(
            normalizeMfTextToTokens(h.symbol).filter(
              (t) => !MF_PLAN_STOP_WORDS.has(t) && !['fof', 'mf', 'nav'].includes(t),
            ),
          ),
        )
      : [];

  if (queryTokens.length <= 3 && symTokens.length > 0) {
    queryTokens = Array.from(new Set([...queryTokens, ...symTokens]));
  }
  if (queryTokens.length === 0) return null;

  const queryFirst = queryTokens[0];
  let bestEntry: AmfiSchemeEntry | null = null;
  let bestScore = 0;

  for (const entry of catalog.entries) {
    if (entry.coreTokens.length === 0) continue;
    const entrySet = new Set(entry.coreTokens);

    const { matchedWeight, matchedCount, firstWordMatched, extraQualifierPenalty } =
      countMfFuzzyOverlap(queryTokens, entry.coreTokens);
    if (matchedCount === 0) continue;

    const queryCoverage = matchedWeight / queryTokens.length;
    const schemeCoverage = matchedWeight / entry.coreTokens.length;
    const isEdelweissBharatBond =
      queryFirst === 'edelweiss' && entrySet.has('bharat') && entrySet.has('bond');

    // Require strong coverage of the user's holding words
    if (queryCoverage < 0.55 && matchedCount < 3) continue;
    // If query has 2+ words and first word is AMC (e.g. "edelweiss"), require it in scheme or Bharat Bond alias
    if (
      queryTokens.length >= 2 &&
      !firstWordMatched &&
      !isEdelweissBharatBond &&
      queryCoverage < 0.8
    ) {
      continue;
    }

    let score = queryCoverage * 60 + schemeCoverage * 36 - extraQualifierPenalty;
    if (firstWordMatched) score += 6;
    if (mfTokenMatchStrength(queryFirst, entry.coreTokens[0]) > 0) score += 6;
    for (const st of symTokens) {
      if (entrySet.has(st)) score += 2;
    }

    // Strongly penalize discontinued/stale AMFI schemes (e.g. old Bonus / Institutional plans)
    if (isMfPriceDateStale(entry.priceDate)) {
      score -= 30;
    }
    if (!/\b(bonus)\b/i.test(combinedMeta) && /\bbonus\b/i.test(entry.fullName)) {
      score -= 20;
    }
    if (!/\b(institutional|inst)\b/i.test(combinedMeta) && /\binstitutional\b/i.test(entry.fullName)) {
      score -= 20;
    }

    // Plan preference
    if (wantsRegular) {
      if (entry.isRegular) score += 10;
      else if (entry.isDirect) score -= 6;
    } else {
      if (entry.isDirect) score += 10;
      else if (entry.isRegular) score -= 6;
    }

    // Option preference
    if (wantsIdcw) {
      if (entry.isIdcw) score += 10;
      else if (entry.isGrowth) score -= 6;
    } else {
      if (entry.isGrowth) score += 10;
      else if (entry.isIdcw) score -= 6;
    }

    if (score > bestScore) {
      bestScore = score;
      bestEntry = entry;
    }
  }

  return bestScore >= 45 ? bestEntry : null;
}

async function fetchGrowwMutualFundNav(
  h: HoldingSyncInput,
  matchedEntry: AmfiSchemeEntry | null,
): Promise<{ price: number; prevClose: number; schemeName: string; priceDate?: string } | null> {
  try {
    const combinedMeta = `${h.name} ${h.symbol} ${h.notes || ''}`;
    const wantsRegular = /\b(regular|reg)\b/i.test(combinedMeta);
    const wantsIdcw = /\b(idcw|dividend|div)\b/i.test(combinedMeta);
    const symUpper = h.symbol.trim().toUpperCase();
    const expectedIsin =
      matchedEntry?.isinGrowth ||
      matchedEntry?.isinReinv ||
      (/^INF[A-Z0-9]{9}$/.test(symUpper) ? symUpper : '');
    const expectedCode = matchedEntry?.schemeCode || (/^\d{5,7}$/.test(symUpper) ? symUpper : '');

    const cleanNameTokens = normalizeMfTextToTokens(h.name).filter((t) => !MF_PLAN_STOP_WORDS.has(t));
    const queries = Array.from(
      new Set(
        [
          matchedEntry?.fullName || '',
          h.name.trim(),
          cleanNameTokens.slice(0, 5).join(' '),
          expectedIsin,
        ]
          .map((q) => q.replace(/\s+/g, ' ').trim())
          .filter((q) => q.length >= 3),
      ),
    );

    const referenceTokens = Array.from(
      new Set(
        normalizeMfTextToTokens(matchedEntry?.schemeName || h.name).filter(
          (t) => !MF_PLAN_STOP_WORDS.has(t),
        ),
      ),
    );

    const candidateEntries: Array<{ sid: string; title: string; preScore: number }> = [];
    const seenIds = new Set<string>();

    for (const q of queries.slice(0, 3)) {
      const sResp = await fetch(
        `https://groww.in/v1/api/search/v3/query/global/st_p_query?page=0&query=${encodeURIComponent(q)}&size=10&web=true`,
        {
          cache: 'no-store',
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(5000),
        },
      );
      if (!sResp.ok) continue;
      const sJson = (await sResp.json()) as {
        data?: {
          content?: Array<{
            entity_type?: string;
            search_id?: string;
            title?: string;
          }>;
        };
      };
      const items = (sJson?.data?.content ?? []).filter(
        (it) => it.entity_type === 'Scheme' && typeof it.search_id === 'string' && it.search_id.trim().length > 0,
      );
      if (items.length === 0) continue;

      for (const it of items) {
        const sid = it.search_id!.trim();
        const title = (it.title || sid.replace(/-/g, ' ')).trim();
        const sLower = sid.toLowerCase();
        const candTokens = Array.from(
          new Set(normalizeMfTextToTokens(title).filter((t) => !MF_PLAN_STOP_WORDS.has(t))),
        );
        const { matchedWeight, extraQualifierPenalty } = countMfFuzzyOverlap(
          referenceTokens,
          candTokens,
        );
        const qCov = referenceTokens.length > 0 ? matchedWeight / referenceTokens.length : 0;
        const sCov = candTokens.length > 0 ? matchedWeight / candTokens.length : 0;
        let preScore = qCov * 60 + sCov * 36 - extraQualifierPenalty;
        if (wantsRegular ? sLower.includes('regular') : sLower.includes('direct')) preScore += 8;
        if (wantsIdcw ? sLower.includes('idcw') || sLower.includes('dividend') : sLower.includes('growth')) preScore += 8;

        if (!seenIds.has(sid)) {
          seenIds.add(sid);
          candidateEntries.push({ sid, title, preScore });
          if (wantsRegular && sid.includes('-direct-')) {
            const regVariant = sid.replace('-direct-', '-regular-');
            if (!seenIds.has(regVariant)) {
              seenIds.add(regVariant);
              candidateEntries.push({ sid: regVariant, title, preScore: preScore + 2 });
            }
          }
        }
      }
      if (candidateEntries.length >= 6) break;
    }

    if (candidateEntries.length === 0) return null;

    candidateEntries.sort((a, b) => b.preScore - a.preScore);

    let bestUnmatched: {
      price: number;
      prevClose: number;
      schemeName: string;
      priceDate?: string;
      score: number;
    } | null = null;

    for (const cand of candidateEntries.slice(0, 6)) {
      const sid = cand.sid;
      try {
        const dResp = await fetch(
          `https://groww.in/v1/api/data/mf/web/v4/scheme/search/${encodeURIComponent(sid)}`,
          {
            cache: 'no-store',
            headers: { 'User-Agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(5000),
          },
        );
        if (!dResp.ok) continue;
        const d = (await dResp.json()) as {
          scheme_name?: string;
          isin?: string;
          nav?: number | string;
          nav_date?: string;
          plan_type?: string;
          scheme_type?: string;
          simple_return?: {
            scheme_code?: string | number;
            return1d?: number | null;
          };
        };
        const nav = Number(d.nav);
        if (!Number.isFinite(nav) || nav <= 0) continue;

        const detailIsin = (d.isin || '').trim().toUpperCase();
        const detailCode = String(d.simple_return?.scheme_code || '').trim();
        const exactIdMatch =
          (expectedIsin && detailIsin === expectedIsin) ||
          (expectedCode && detailCode === expectedCode);

        // If AMFI already resolved an authoritative ISIN or schemeCode, NEVER substitute a different scheme!
        if ((expectedIsin || expectedCode) && !exactIdMatch) {
          continue;
        }

        const detailName = (d.scheme_name || sid.replace(/-/g, ' ')).trim();
        const priceDate = d.nav_date ? parseAmfiDateToIso(d.nav_date) : undefined;
        const ret1d = Number(d.simple_return?.return1d);
        let prevClose = nav;
        if (Number.isFinite(ret1d) && ret1d !== 0 && 1 + ret1d / 100 > 0) {
          prevClose = Number((nav / (1 + ret1d / 100)).toFixed(4));
        }

        if (exactIdMatch) {
          return {
            price: Number(nav.toFixed(4)),
            prevClose,
            schemeName: detailName,
            priceDate,
          };
        }

        // Verify token match, scheme coverage, and Direct/Regular + Growth/IDCW compatibility
        const planStr = `${d.plan_type || ''} ${detailName}`.toLowerCase();
        const optStr = `${d.scheme_type || ''} ${detailName}`.toLowerCase();
        if (wantsRegular && /\bdirect\b/.test(planStr)) continue;
        if (!wantsRegular && /\bregular\b/.test(planStr)) continue;
        if (wantsIdcw && /\bgrowth\b/.test(optStr) && !/\b(idcw|dividend)\b/.test(optStr)) continue;
        if (!wantsIdcw && /\b(idcw|dividend)\b/.test(optStr)) continue;

        const detailTokens = Array.from(
          new Set(normalizeMfTextToTokens(detailName).filter((t) => !MF_PLAN_STOP_WORDS.has(t))),
        );
        const { matchedWeight, matchedCount, extraQualifierPenalty } = countMfFuzzyOverlap(
          referenceTokens,
          detailTokens,
        );
        const qCov = referenceTokens.length > 0 ? matchedWeight / referenceTokens.length : 0;
        const sCov = detailTokens.length > 0 ? matchedWeight / detailTokens.length : 0;
        if ((qCov < 0.65 && matchedCount < 3) || sCov < 0.6 || extraQualifierPenalty > 0) {
          continue;
        }
        const score = qCov * 60 + sCov * 36 - extraQualifierPenalty;
        if (!bestUnmatched || score > bestUnmatched.score) {
          bestUnmatched = {
            price: Number(nav.toFixed(4)),
            prevClose,
            schemeName: detailName,
            priceDate,
            score,
          };
        }
      } catch {
        continue;
      }
    }

    if (bestUnmatched) {
      return {
        price: bestUnmatched.price,
        prevClose: bestUnmatched.prevClose,
        schemeName: bestUnmatched.schemeName,
        priceDate: bestUnmatched.priceDate,
      };
    }

    return null;
  } catch {
    return null;
  }
}

async function fetchIndianMutualFundNav(
  h: HoldingSyncInput,
): Promise<{
  price: number;
  prevClose: number;
  schemeName: string;
  priceDate?: string;
  sourceName: 'Groww MF' | 'AMFI NAV';
} | null> {
  try {
    const catalog = await getAmfiCatalog();
    const matchedEntry = catalog ? findBestAmfiScheme(catalog, h) : null;
    let schemeCode: string | null = matchedEntry?.schemeCode ?? (/^\d{5,7}$/.test(h.symbol.trim()) ? h.symbol.trim() : null);

    // Fetch Groww Mutual Fund NAV in parallel once matchedEntry is known
    const growwPromise = fetchGrowwMutualFundNav(h, matchedEntry);

    if (!schemeCode) {
      // Fallback to mfapi search ONLY with strict token + plan/option validation
      const combinedMeta = `${h.name} ${h.symbol} ${h.notes || ''}`;
      const wantsRegular = /\b(regular|reg)\b/i.test(combinedMeta);
      const wantsIdcw = /\b(idcw|dividend|div)\b/i.test(combinedMeta);
      const cleanTerms = Array.from(
        new Set(normalizeMfTextToTokens(h.name).filter((t) => !MF_PLAN_STOP_WORDS.has(t))),
      );
      const searchCandidates = Array.from(
        new Set([h.name.trim(), cleanTerms.slice(0, 4).join(' ')].filter((q) => q.length >= 6)),
      );
      for (const q of searchCandidates) {
        const searchUrl = `https://api.mfapi.in/mf/search?q=${encodeURIComponent(q)}`;
        const searchResp = await fetch(searchUrl, { signal: AbortSignal.timeout(5000) });
        if (!searchResp.ok) continue;
        const matches = (await searchResp.json()) as Array<{ schemeCode?: number; schemeName?: string }>;
        if (!Array.isArray(matches) || matches.length === 0) continue;

        let bestMatch: { code: string; score: number } | null = null;
        for (const m of matches) {
          if (!m.schemeCode || !m.schemeName) continue;
          const nameStr = m.schemeName;
          if (!/\b(bonus)\b/i.test(combinedMeta) && /\bbonus\b/i.test(nameStr)) continue;
          if (!/\b(institutional|inst)\b/i.test(combinedMeta) && /\binstitutional\b/i.test(nameStr)) continue;

          const candTokens = Array.from(
            new Set(normalizeMfTextToTokens(nameStr).filter((t) => !MF_PLAN_STOP_WORDS.has(t))),
          );
          const { matchedWeight, matchedCount, extraQualifierPenalty } = countMfFuzzyOverlap(
            cleanTerms,
            candTokens,
          );
          const qCov = cleanTerms.length > 0 ? matchedWeight / cleanTerms.length : 0;
          const sCov = candTokens.length > 0 ? matchedWeight / candTokens.length : 0;
          if ((qCov < 0.65 && matchedCount < 3) || sCov < 0.55) continue;

          let score = qCov * 60 + sCov * 36 - extraQualifierPenalty;
          const isDir = /\bdirect\b/i.test(nameStr);
          const isReg = /\bregular\b/i.test(nameStr);
          const isGr = /\bgrowth\b/i.test(nameStr);
          const isDiv = /\b(idcw|dividend)\b/i.test(nameStr);
          if (wantsRegular ? isReg : isDir) score += 10;
          else if (wantsRegular ? isDir : isReg) score -= 6;
          if (wantsIdcw ? isDiv : isGr) score += 10;
          else if (wantsIdcw ? isGr : isDiv) score -= 6;

          if (score >= 45 && (!bestMatch || score > bestMatch.score)) {
            bestMatch = { code: String(m.schemeCode), score };
          }
        }
        if (bestMatch) {
          schemeCode = bestMatch.code;
          break;
        }
      }
    }

    let amfiResult: {
      price: number;
      prevClose: number;
      schemeName: string;
      priceDate?: string;
    } | null = null;

    if (schemeCode) {
      try {
        const navResp = await fetch(`https://api.mfapi.in/mf/${schemeCode}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(5000),
        });
        if (navResp.ok) {
          const navData = (await navResp.json()) as {
            meta?: { scheme_name?: string };
            data?: Array<{ date?: string; nav?: string }>;
          };
          const mfLatest = Number(navData.data?.[0]?.nav);
          const mfPrev = Number(navData.data?.[1]?.nav);
          const mfDate = navData.data?.[0]?.date ? parseAmfiDateToIso(navData.data[0].date) : undefined;

          const useAmfiLatest =
            matchedEntry &&
            (!mfDate || !matchedEntry.priceDate || matchedEntry.priceDate >= mfDate);

          const price = useAmfiLatest
            ? matchedEntry.nav
            : Number.isFinite(mfLatest) && mfLatest > 0
              ? Number(mfLatest.toFixed(4))
              : matchedEntry?.nav;

          if (price && price > 0) {
            let prevClose = price;
            if (useAmfiLatest && Number.isFinite(mfLatest) && mfLatest > 0 && mfDate && mfDate !== matchedEntry?.priceDate) {
              prevClose = Number(mfLatest.toFixed(4));
            } else if (Number.isFinite(mfPrev) && mfPrev > 0) {
              prevClose = Number(mfPrev.toFixed(4));
            }
            amfiResult = {
              price,
              prevClose,
              schemeName: matchedEntry?.fullName || navData.meta?.scheme_name || h.name,
              priceDate: useAmfiLatest ? matchedEntry?.priceDate : mfDate,
            };
          }
        }
      } catch {
        // Fall back to direct AMFI NAV if mfapi times out
      }

      if (!amfiResult && matchedEntry) {
        amfiResult = {
          price: matchedEntry.nav,
          prevClose: matchedEntry.nav,
          schemeName: matchedEntry.fullName,
          priceDate: matchedEntry.priceDate,
        };
      }
    }

    const growwResult = await growwPromise;
    if (growwResult) {
      const growwIsSameOrNewer =
        !amfiResult ||
        !amfiResult.priceDate ||
        (growwResult.priceDate && growwResult.priceDate >= amfiResult.priceDate);

      if (growwIsSameOrNewer) {
        let prevClose = growwResult.prevClose;
        if (
          amfiResult &&
          amfiResult.priceDate &&
          growwResult.priceDate &&
          amfiResult.priceDate < growwResult.priceDate
        ) {
          prevClose = amfiResult.price;
        } else if (
          amfiResult &&
          amfiResult.prevClose > 0 &&
          amfiResult.prevClose !== growwResult.price
        ) {
          // Prefer official AMFI previous day NAV over Groww's rounded 1d % estimate
          prevClose = amfiResult.prevClose;
        }
        return {
          price: growwResult.price,
          prevClose,
          schemeName: growwResult.schemeName,
          priceDate: growwResult.priceDate || amfiResult?.priceDate,
          sourceName: 'Groww MF',
        };
      }
    }

    if (amfiResult) {
      return {
        ...amfiResult,
        sourceName: 'AMFI NAV',
      };
    }

    return null;
  } catch {
    return null;
  }
}

interface NpsSchemeEntry {
  schemeCode: string;
  pfmCode: string;
  pfmName: string;
  pfmKey: string;
  schemeName: string;
  schemeLetter: 'E' | 'C' | 'G' | 'A' | 'CG' | 'SG' | 'TAX_SAVER' | 'OTHER';
  tier: 'TIER_1' | 'TIER_2' | 'OTHER';
  channel: 'POP' | 'DIRECT' | 'GS' | 'OTHER';
  nav: number;
  oneDayPct: number | null;
  prevClose: number;
  priceDate?: string;
}

interface NpsCatalog {
  fetchedAt: number;
  entries: NpsSchemeEntry[];
  byCode: Map<string, NpsSchemeEntry>;
}

let npsCatalogCache: NpsCatalog | null = null;
let npsCatalogPromise: Promise<NpsCatalog | null> | null = null;
const NPS_CACHE_TTL_MS = 60 * 1000;

function detectNpsPfmKey(text: string): string {
  const s = text.toLowerCase();
  if (/\bsbi\b|state\s*bank/.test(s)) return 'sbi';
  if (/\buti\b/.test(s)) return 'uti';
  if (/\blic\b/.test(s)) return 'lic';
  if (/\bkotak\b/.test(s)) return 'kotak';
  if (/\bicici\b/.test(s)) return 'icici';
  if (/\bhdfc\b/.test(s)) return 'hdfc';
  if (/aditya\s*birla|\babsl\b/.test(s)) return 'aditya birla';
  if (/\btata\b/.test(s)) return 'tata';
  if (/\bmax\b/.test(s)) return 'max';
  if (/\baxis\b/.test(s)) return 'axis';
  if (/\bdsp\b/.test(s)) return 'dsp';
  return '';
}

function classifyNpsSchemeLetter(
  schemeName: string,
): 'E' | 'C' | 'G' | 'A' | 'CG' | 'SG' | 'TAX_SAVER' | 'OTHER' {
  const u = schemeName.toUpperCase();
  if (/\bTAX\s*SAVER\b/.test(u)) return 'TAX_SAVER';
  if (/\bSCHEME\s*E\b/.test(u)) return 'E';
  if (/\bSCHEME\s*C\b/.test(u)) return 'C';
  if (/\bSCHEME\s*G\b/.test(u)) return 'G';
  if (/\bSCHEME\s*A\b/.test(u)) return 'A';
  if (/\bCENTRAL\s*GOVT\b|\bCORPORATE-CG\b/.test(u)) return 'CG';
  if (/\bSTATE\s*GOVT\b/.test(u)) return 'SG';
  return 'OTHER';
}

function classifyNpsTier(schemeName: string): 'TIER_1' | 'TIER_2' | 'OTHER' {
  const u = schemeName.toUpperCase();
  if (/\bTIER\s*(?:II|2)\b|\bTIER\s*-\s*(?:II|2)\b/.test(u)) return 'TIER_2';
  if (/\bTIER\s*(?:I|1)\b|\bTIER\s*-\s*(?:I|1)\b/.test(u)) return 'TIER_1';
  return 'OTHER';
}

function classifyNpsChannel(schemeName: string): 'POP' | 'DIRECT' | 'GS' | 'OTHER' {
  const u = schemeName.toUpperCase();
  if (/\bDIRECT\b/.test(u)) return 'DIRECT';
  if (/\bGS\b/.test(u)) return 'GS';
  if (/\bPOP\b/.test(u)) return 'POP';
  return 'OTHER';
}

async function getNpsCatalog(): Promise<NpsCatalog | null> {
  if (npsCatalogCache && Date.now() - npsCatalogCache.fetchedAt < NPS_CACHE_TTL_MS) {
    return npsCatalogCache;
  }
  if (npsCatalogPromise) return npsCatalogPromise;

  npsCatalogPromise = (async () => {
    try {
      const resp = await fetch('https://npsnav.in/api/latest', {
        cache: 'no-store',
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (!resp.ok) return null;
      const json = (await resp.json()) as {
        data?: Array<{
          'PFM Code'?: string;
          'PFM Name'?: string;
          'Scheme Code'?: string;
          'Scheme Name'?: string;
          NAV?: string | number;
          '1D'?: string | number;
          'Last Updated'?: string;
        }>;
      };
      const rows = Array.isArray(json?.data) ? json.data : [];
      const entries: NpsSchemeEntry[] = [];
      const byCode = new Map<string, NpsSchemeEntry>();

      for (const r of rows) {
        const schemeCode = String(r['Scheme Code'] || '').trim().toUpperCase();
        const schemeName = String(r['Scheme Name'] || '').trim();
        const pfmCode = String(r['PFM Code'] || '').trim().toUpperCase();
        const pfmName = String(r['PFM Name'] || '').trim();
        const nav = Number(r.NAV);
        if (!schemeCode || !schemeName || !Number.isFinite(nav) || nav <= 0) continue;

        const raw1d = r['1D'] !== undefined && r['1D'] !== null && String(r['1D']).trim() !== '' ? Number(r['1D']) : NaN;
        const oneDayPct = Number.isFinite(raw1d) ? raw1d : null;
        const prevClose =
          oneDayPct !== null && 1 + oneDayPct / 100 > 0
            ? Number((nav / (1 + oneDayPct / 100)).toFixed(4))
            : Number(nav.toFixed(4));
        const priceDate = r['Last Updated'] ? parseAmfiDateToIso(String(r['Last Updated'])) : undefined;

        const entry: NpsSchemeEntry = {
          schemeCode,
          pfmCode,
          pfmName,
          pfmKey: detectNpsPfmKey(pfmName),
          schemeName,
          schemeLetter: classifyNpsSchemeLetter(schemeName),
          tier: classifyNpsTier(schemeName),
          channel: classifyNpsChannel(schemeName),
          nav: Number(nav.toFixed(4)),
          oneDayPct,
          prevClose,
          priceDate,
        };
        entries.push(entry);
        byCode.set(schemeCode, entry);
      }

      if (entries.length === 0) return null;
      const catalog: NpsCatalog = { fetchedAt: Date.now(), entries, byCode };
      npsCatalogCache = catalog;
      return catalog;
    } catch {
      return null;
    } finally {
      npsCatalogPromise = null;
    }
  })();

  return npsCatalogPromise;
}

function findBestNpsScheme(
  catalog: NpsCatalog,
  h: HoldingSyncInput,
): NpsSchemeEntry | null {
  const combined = `${h.symbol} ${h.name} ${h.exchange} ${h.notes || ''}`;
  const codeMatch = combined.toUpperCase().match(/\bSM\d{6}\b/);
  if (codeMatch && catalog.byCode.has(codeMatch[0])) {
    return catalog.byCode.get(codeMatch[0])!;
  }

  const pfmKey = detectNpsPfmKey(combined);
  if (!pfmKey) return null;

  const isTier2 = /\b(?:tier[\s\-]*(?:ii|2)|t2|tax\s*saver|composite)\b/i.test(combined);
  const desiredTier: 'TIER_1' | 'TIER_2' = isTier2 ? 'TIER_2' : 'TIER_1';

  let desiredChannel: 'DIRECT' | 'GS' | 'POP' = 'POP';
  if (/\b(direct|enps)\b/i.test(combined)) desiredChannel = 'DIRECT';
  else if (/\bgs\b|govt\s*sector/i.test(combined)) desiredChannel = 'GS';

  const hasEquityAdv = /equity\s*advantage/i.test(combined);
  const hasSurakshit = /surakshit/i.test(combined);
  const hasVatsalya = /vatsalya/i.test(combined);
  const hasSanchay = /sanchay/i.test(combined);
  const hasComposite = /composite/i.test(combined);
  const hasNpsLite = /nps\s*lite/i.test(combined);
  const hasTaxSaver = /tax\s*saver/i.test(combined);

  let desiredLetter: NpsSchemeEntry['schemeLetter'] | null = null;
  if (hasTaxSaver) desiredLetter = 'TAX_SAVER';
  else if (!hasEquityAdv && /\bscheme[\s\-:]*e\b|[\-_]e\b|\be[\-_]t[12]\b|\bt[12][\-_]e\b|\bequity\b|\bnps[\s\-_]*e\b/i.test(`${h.name} ${h.symbol}`)) desiredLetter = 'E';
  else if (/\bscheme[\s\-:]*c\b|[\-_]c\b|\bc[\-_]t[12]\b|\bt[12][\-_]c\b|\bcorp(?:orate)?\s*(?:bond|debt)\b|\bnps[\s\-_]*c\b/i.test(`${h.name} ${h.symbol}`)) desiredLetter = 'C';
  else if (/\bscheme[\s\-:]*g\b|[\-_]g\b|\bg[\-_]t[12]\b|\bt[12][\-_]g\b|\bg[\-\s]*sec\b|\bgilt\b|\bgov(?:ernment)?\s*sec|\bnps[\s\-_]*g\b/i.test(`${h.name} ${h.symbol}`)) desiredLetter = 'G';
  else if (/\bscheme[\s\-:]*a\b|[\-_]a\b|\ba[\-_]t[12]\b|\bt[12][\-_]a\b|\balt(?:ernative|ernate)?\b|\bnps[\s\-_]*a\b/i.test(`${h.name} ${h.symbol}`)) desiredLetter = 'A';
  else if (/\bcentral\s*govt\b|[\-_]cg\b/i.test(`${h.name} ${h.symbol}`)) desiredLetter = 'CG';
  else if (/\bstate\s*govt\b|[\-_]sg\b/i.test(`${h.name} ${h.symbol}`)) desiredLetter = 'SG';

  const pfmEntries = catalog.entries.filter((e) => e.pfmKey === pfmKey);
  if (pfmEntries.length === 0) return null;

  let best: NpsSchemeEntry | null = null;
  let bestScore = -999;

  for (const e of pfmEntries) {
    let score = 0;
    const upperName = e.schemeName.toUpperCase();

    if (desiredLetter) {
      if (e.schemeLetter !== desiredLetter) continue;
      score += 50;
    }

    if (hasEquityAdv && !/EQUITY ADVANTAGE/.test(upperName)) continue;
    if (hasSurakshit && !/SURAKSHIT/.test(upperName)) continue;
    if (hasVatsalya && !/VATSALYA/.test(upperName)) continue;
    if (hasSanchay && !/SANCHAY/.test(upperName)) continue;
    if (hasComposite && !/COMPOSITE/.test(upperName)) continue;
    if (hasNpsLite && !/NPS LITE/.test(upperName)) continue;

    if (!hasEquityAdv && !hasSurakshit && !hasVatsalya && !hasSanchay && !hasComposite && !hasNpsLite) {
      if (/VATSALYA|SANCHAY|JEEVAN|AKSHAY|UPS|APY/.test(upperName)) score -= 25;
    }

    if (e.tier === desiredTier) score += 25;
    else if (e.tier !== 'OTHER') score -= 25;

    if (e.channel === desiredChannel) score += 15;
    else if (desiredChannel === 'POP' && e.channel === 'DIRECT') score += 8;
    else if (e.channel === 'GS') score += 4;

    if (e.nav !== 10) score += 5;

    if (score > bestScore) {
      bestScore = score;
      best = e;
    }
  }

  return bestScore >= 20 ? best : null;
}

function parseNpsCorpusAllocation(
  h: HoldingSyncInput,
): Array<{ letter: 'E' | 'C' | 'G' | 'A'; weight: number }> {
  const text = `${h.name} ${h.notes || ''}`;
  const weights: Array<{ letter: 'E' | 'C' | 'G' | 'A'; weight: number }> = [];

  const eMatch = text.match(/(\d+(?:\.\d+)?)\s*%\s*(?:equity|scheme\s*e|\be\b)/i);
  const cMatch = text.match(/(\d+(?:\.\d+)?)\s*%\s*(?:corp(?:orate)?\s*(?:bond|debt)|scheme\s*c|\bc\b)/i);
  const gMatch = text.match(/(\d+(?:\.\d+)?)\s*%\s*(?:g[\-\s]*sec|gilt|gov(?:ernment)?\s*sec|scheme\s*g|\bg\b)/i);
  const aMatch = text.match(/(\d+(?:\.\d+)?)\s*%\s*(?:alt(?:ernative|ernate)?|scheme\s*a|\ba\b)/i);

  if (eMatch) weights.push({ letter: 'E', weight: Number(eMatch[1]) });
  if (cMatch) weights.push({ letter: 'C', weight: Number(cMatch[1]) });
  if (gMatch) weights.push({ letter: 'G', weight: Number(gMatch[1]) });
  if (aMatch) weights.push({ letter: 'A', weight: Number(aMatch[1]) });

  if (weights.length > 0) {
    const total = weights.reduce((s, w) => s + w.weight, 0);
    if (total > 0) {
      return weights.map((w) => ({ letter: w.letter, weight: w.weight / total }));
    }
  }

  if (/E\s*\/\s*C\s*\/\s*G/i.test(text)) {
    return [
      { letter: 'E', weight: 0.5 },
      { letter: 'C', weight: 0.3 },
      { letter: 'G', weight: 0.2 },
    ];
  }
  return [];
}

async function fetchIndianNpsNav(
  h: HoldingSyncInput,
): Promise<{
  price: number;
  prevClose: number;
  schemeName: string;
  priceDate?: string;
  isCorpusSync?: boolean;
  alreadySynced?: boolean;
} | null> {
  const catalog = await getNpsCatalog();
  if (!catalog) return null;

  const isCorpusAccount = h.quantity === 1 && h.currentPrice > 500;
  const matched = findBestNpsScheme(catalog, h);

  if (!isCorpusAccount) {
    if (!matched) return null;
    return {
      price: matched.nav,
      prevClose: matched.prevClose,
      schemeName: `${matched.schemeCode} · ${matched.schemeName}`,
      priceDate: matched.priceDate,
    };
  }

  // Corpus mode (qty === 1 and balance > 500): update by real NPS daily % return once per NAV date
  const combined = `${h.symbol} ${h.name} ${h.exchange} ${h.notes || ''}`;
  const pfmKey = matched?.pfmKey || detectNpsPfmKey(combined);
  if (!pfmKey) return null;

  const isTier2 = /\b(?:tier[\s\-]*(?:ii|2)|t2)\b/i.test(combined);
  const targetTier: 'TIER_1' | 'TIER_2' = isTier2 ? 'TIER_2' : 'TIER_1';
  const alloc = parseNpsCorpusAllocation(h);

  let weighted1dPct = 0;
  let weightTotal = 0;
  let latestDate: string | undefined = matched?.priceDate;
  const usedNames: string[] = [];

  if (alloc.length > 0) {
    for (const part of alloc) {
      const partMatch =
        catalog.entries.find(
          (e) =>
            e.pfmKey === pfmKey &&
            e.tier === targetTier &&
            e.schemeLetter === part.letter &&
            e.channel === 'POP' &&
            e.oneDayPct !== null,
        ) ||
        catalog.entries.find(
          (e) =>
            e.pfmKey === pfmKey &&
            e.tier === targetTier &&
            e.schemeLetter === part.letter &&
            e.oneDayPct !== null,
        );
      if (partMatch && partMatch.oneDayPct !== null) {
        weighted1dPct += partMatch.oneDayPct * part.weight;
        weightTotal += part.weight;
        if (partMatch.priceDate && (!latestDate || partMatch.priceDate > latestDate)) {
          latestDate = partMatch.priceDate;
        }
        usedNames.push(`${part.letter}:${Math.round(part.weight * 100)}%`);
      }
    }
  } else if (matched && matched.oneDayPct !== null) {
    weighted1dPct = matched.oneDayPct;
    weightTotal = 1;
    latestDate = matched.priceDate;
    usedNames.push(matched.schemeCode);
  }

  if (weightTotal <= 0 || !latestDate) return null;
  const normalizedPct = weighted1dPct / weightTotal;

  if (h.lastPriceDate && h.lastPriceDate >= latestDate) {
    return {
      price: h.currentPrice,
      prevClose: h.previousClose || h.currentPrice,
      schemeName: `${pfmKey.toUpperCase()} (${usedNames.join('/')})`,
      priceDate: latestDate,
      isCorpusSync: true,
      alreadySynced: true,
    };
  }

  const nextBalance = Number((h.currentPrice * (1 + normalizedPct / 100)).toFixed(2));
  return {
    price: nextBalance,
    prevClose: h.currentPrice,
    schemeName: `${pfmKey.toUpperCase()} (${usedNames.join('/')}) ${normalizedPct >= 0 ? '+' : ''}${normalizedPct.toFixed(2)}%`,
    priceDate: latestDate,
    isCorpusSync: true,
  };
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
        priceDate?: string;
        method: 'MARKET_QUOTE' | 'DAILY_ACCRUAL' | 'UNCHANGED';
        note: string;
      }> = [];

      await Promise.all(
        holdings.map(async (h) => {
          const looksLikeIndianNps =
            h.assetClass === 'NPS' ||
            /^SM\d{6}$/i.test(h.symbol.trim()) ||
            /\b(NPS|PENSION\s*FUND|PRAN|PFM\d{3})\b/i.test(
              `${h.name} ${h.symbol} ${h.exchange}`,
            );

          // 0. Indian NPS Pension Funds -> Official India PFRDA / NPSNAV feed directly
          if (looksLikeIndianNps) {
            const npsNav = await fetchIndianNpsNav(h);
            if (npsNav) {
              updates.push({
                id: h.id,
                symbol: h.symbol,
                newPrice: npsNav.price,
                previousClose: npsNav.prevClose,
                priceDate: npsNav.priceDate || targetDate,
                method: npsNav.alreadySynced ? 'UNCHANGED' : 'MARKET_QUOTE',
                note: npsNav.alreadySynced
                  ? `NPS NAV already synced for ${npsNav.priceDate} (${npsNav.schemeName})`
                  : `NPS NAV (${npsNav.schemeName})`,
              });
              return;
            }
            if (h.couponRate > 0 && h.lastPriceDate !== targetDate && h.currentPrice > 0) {
              const accrued = Number((h.currentPrice * (1 + h.couponRate / 100 / 365)).toFixed(2));
              updates.push({
                id: h.id,
                symbol: h.symbol,
                newPrice: accrued,
                previousClose: h.currentPrice,
                priceDate: targetDate,
                method: 'DAILY_ACCRUAL',
                note: `${h.couponRate}% p.a. NPS daily accrual`,
              });
              return;
            }
            updates.push({
              id: h.id,
              symbol: h.symbol,
              newPrice: h.currentPrice,
              previousClose: h.previousClose || h.currentPrice,
              priceDate: h.lastPriceDate,
              method: 'UNCHANGED',
              note:
                h.lastPriceDate === targetDate
                  ? 'Already synced today'
                  : 'NPS quote unavailable; include PFM & Scheme (e.g. HDFC Scheme E Tier I or SM008001)',
            });
            return;
          }

          const cleanUpperSym = normalizeHoldingSymbol(h.symbol).cleaned.replace(/\.(NS|BO)$/i, '');
          const isExplicitExchangeStockOrEtf =
            ['IN_EQUITY', 'REIT', 'INVIT'].includes(h.assetClass) ||
            ['HDB', 'IBN', 'WIT', 'INFY', 'EDELWEISS', 'EGOLD', 'ESILVER', 'EBANKNIFTY'].includes(
              cleanUpperSym,
            ) ||
            /^EBBETF/i.test(cleanUpperSym);
          const hasIndianAmcOrMfHint =
            /\b(EDELWEISS|MOTILAL|MIRAE|KOTAK|HDFC|ICICI|SBI|AXIS|NIPPON|DSP|FRANKLIN|INVESCO|PGIM|TATA|QUANT|BANDHAN|HSBC|UTI|CANARA|ADITYA\s*BIRLA|PARAG\s*PARIKH|PPFAS)\b/i.test(
              `${h.name} ${h.symbol}`,
            );
          const isNonMfFixedDeposit =
            h.couponRate > 0 &&
            /\b(FD|FIXED\s*DEPOSIT|RD|SAVINGS|CASH|PPF)\b/i.test(`${h.name} ${h.symbol} ${h.exchange}`);
          const looksLikeIndianMutualFund =
            h.assetClass === 'MUTUAL_FUND' ||
            /^INF[A-Z0-9]{9}$/i.test(h.symbol.trim()) ||
            /\b(AMFI|MF|MUTUAL\s*FUND)\b/i.test(h.exchange || '') ||
            ((h.currency === 'INR' || hasIndianAmcOrMfHint) &&
              /\b(FOF|F\.?O\.?F\.?|FUND\s+OF\s+FUNDS?|OFF[-\s]?SHORE\s+FUND|DIRECT\s+PLAN|REGULAR\s+PLAN|MUTUAL\s+FUND)\b/i.test(
                `${h.name} ${h.symbol}`,
              )) ||
            (hasIndianAmcOrMfHint &&
              !isExplicitExchangeStockOrEtf &&
              !isNonMfFixedDeposit &&
              (['US_EQUITY', 'GLOBAL_EQUITY', 'OTHER'].includes(h.assetClass) ||
                /\b(FUND|INDEX|OMNI|US\s*TECH|GOLD\s*(?:&|AND)\s*SILVER|GREATER\s*CHINA|ASEAN|EUROPE|EMERGING|BHARAT\s*BOND|BALANCED|ARBITRAGE|FLEXI|MIDCAP|SMALLCAP|LARGECAP)\b/i.test(
                  `${h.name} ${h.symbol}`,
                )));

          // 1. Mutual Funds & Indian FoFs -> Groww MF + official AMFI NAVAll/MFAPI, then Indian ETF quote
          if (looksLikeIndianMutualFund) {
            const mfNav = await fetchIndianMutualFundNav(h);
            if (mfNav) {
              updates.push({
                id: h.id,
                symbol: h.symbol,
                newPrice: mfNav.price,
                previousClose: mfNav.prevClose,
                priceDate: mfNav.priceDate || targetDate,
                method: 'MARKET_QUOTE',
                note: `${mfNav.sourceName} (${mfNav.schemeName})`,
              });
              return;
            }
            const etfQuote = await fetchQuoteForHolding(h);
            if (etfQuote) {
              updates.push({
                id: h.id,
                symbol: h.symbol,
                newPrice: etfQuote.price,
                previousClose: etfQuote.prevClose,
                priceDate: etfQuote.priceDate || targetDate,
                method: 'MARKET_QUOTE',
                note: `Market quote (${etfQuote.tickerUsed})`,
              });
              return;
            }
            unresolvedMarketHoldings.push(h);
            return;
          }

          // 2. Listed Equities, REITs, InvITs, Bonds -> Groww India first (Moneycontrol fallback); US/Global via Yahoo
          if (['IN_EQUITY', 'US_EQUITY', 'GLOBAL_EQUITY', 'REIT', 'INVIT', 'BOND'].includes(h.assetClass)) {
            const quote = await fetchQuoteForHolding(h);
            if (quote) {
              updates.push({
                id: h.id,
                symbol: h.symbol,
                newPrice: quote.price,
                previousClose: quote.prevClose,
                priceDate: quote.priceDate || targetDate,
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
                priceDate: targetDate,
                method: h.lastPriceDate !== targetDate ? 'DAILY_ACCRUAL' : 'UNCHANGED',
                note: `${h.couponRate}% annual coupon daily accrual`,
              });
              return;
            }
            unresolvedMarketHoldings.push(h);
            return;
          }

          // 3. Other / Listed-Misc -> Try live quote if exchange looks like a stock exchange or non-bank equity ticker
          const hasExchangeTicker =
            h.assetClass === 'OTHER' &&
            (/\b(NSE|NSI|BSE|NASDAQ|NYSE|NYSE\s*ARCA|AMEX|LSE)\b/i.test(h.exchange || '') ||
              (h.couponRate === 0 &&
                h.symbol.trim().length > 0 &&
                !/\b(FD|CASH|SAVINGS|RD|PPF|BANK|EPF|NPS|SGB)\b/i.test(
                  `${h.symbol} ${h.exchange} ${h.name}`,
                )));

          if (hasExchangeTicker) {
            const otherQuote = await fetchQuoteForHolding(h);
            if (otherQuote) {
              updates.push({
                id: h.id,
                symbol: h.symbol,
                newPrice: otherQuote.price,
                previousClose: otherQuote.prevClose,
                priceDate: otherQuote.priceDate || targetDate,
                method: 'MARKET_QUOTE',
                note: `Live quote (${otherQuote.tickerUsed})`,
              });
              return;
            }
          }

          // 4. EPF & Other -> Daily yield accrual if couponRate > 0
          if (h.couponRate > 0 && h.lastPriceDate !== targetDate && h.currentPrice > 0) {
            const accrued = Number((h.currentPrice * (1 + h.couponRate / 100 / 365)).toFixed(2));
            updates.push({
              id: h.id,
              symbol: h.symbol,
              newPrice: accrued,
              previousClose: h.currentPrice,
              priceDate: targetDate,
              method: 'DAILY_ACCRUAL',
              note: `${h.couponRate}% p.a. daily interest accrual`,
            });
          } else {
            updates.push({
              id: h.id,
              symbol: h.symbol,
              newPrice: h.currentPrice,
              previousClose: h.previousClose || h.currentPrice,
              priceDate: h.lastPriceDate,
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
                  priceDate: u.lastPriceDate,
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
              priceDate: u.lastPriceDate,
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
            priceDate: u.lastPriceDate,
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
- Provide numeric values (0 if unknown, never NaN or null for numbers). If the statement mentions a recurring monthly SIP / installment amount or SIP date, extract sipAmount and sipDay (0 if not mentioned). If a dividend/distribution ex-date / cutoff date or dividend payout value is mentioned, extract dividendCutoffDate (YYYY-MM-DD, else "") and dividendValue (0 if not mentioned).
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
                      dividendCutoffDate: { type: Type.STRING },
                      dividendValue: { type: Type.NUMBER },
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
                      'dividendCutoffDate',
                      'dividendValue',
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
4. RECORD CORRECTIONS: If the user explicitly asks to correct, fix, update, add, or remove values in their portfolio holding records (e.g., correcting quantity, average buy cost, current price/NAV/corpus value, monthly SIP amount, SIP day, dividend cutoff date, dividend value, coupon rate, owner relation like Spouse/Son/Daughter, holder name, maturity date, symbol, name, asset class, or adding/removing a holding), emit exact structured entries in "suggestedHoldingOperations" and a concise 1-line "suggestedRecordSummary".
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
                      dividendCutoffDate: { type: Type.STRING, nullable: true },
                      dividendValue: { type: Type.NUMBER, nullable: true },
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
        for (const numKey of ['quantity', 'avgCost', 'currentPrice', 'previousClose', 'sipAmount', 'dividendValue']) {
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
        if (typeof rawOp.dividendCutoffDate === 'string') {
          cleanedOp.dividendCutoffDate = rawOp.dividendCutoffDate.trim().slice(0, 20);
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

  // 5. Live Investment Blinker Pulse & Per-Holding Dividend Announcements + Top 2-3 News
  const decodeXmlText = (input: string): string =>
    input
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const extractRssTag = (block: string, tag: string): string => {
    const match = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
    return match ? decodeXmlText(match[1]) : '';
  };

  interface RssHeadlineItem {
    title: string;
    publishedDate: string;
    sourceName: string;
    sourceUrl: string;
  }

  const formatRssPubDate = (rawDate: string): string => {
    if (!rawDate) return '';
    const parsed = new Date(rawDate);
    if (Number.isNaN(parsed.getTime())) return rawDate.slice(0, 16);
    return parsed.toISOString().slice(0, 10);
  };

  const buildNewsQueryBase = (h: {
    name?: string;
    symbol?: string;
    assetClass?: string;
  }): { primaryQuery: string; shortName: string; cleanSymbol: string } => {
    const rawName = String(h.name || '')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\b(Ltd|Limited|Inc|Corp|Corporation|PLC|Direct|Growth|Plan|Tier\s*I|Tier\s*II|PFM)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const rawSymbol = String(h.symbol || '')
      .replace(/^(NSE|NSI|BSE|BOM|NASDAQ|NYSE|AMEX|LSE):/i, '')
      .replace(/\.(NS|BO|NSE|BSE)$/i, '')
      .replace(/-EQ$/i, '')
      .trim();

    if (h.assetClass === 'NPS') {
      return {
        primaryQuery: '("NPS" OR "National Pension System" OR "PFRDA") (return OR NAV OR pension OR announcement)',
        shortName: rawName || 'NPS Pension Fund',
        cleanSymbol: rawSymbol,
      };
    }
    if (h.assetClass === 'EPF') {
      return {
        primaryQuery: '("EPFO" OR "EPF interest rate") (PF OR interest OR announcement)',
        shortName: rawName || 'EPFO PF',
        cleanSymbol: rawSymbol,
      };
    }
    if (/^SGB/i.test(rawSymbol) || /sovereign\s+gold\s+bond/i.test(String(h.name || ''))) {
      return {
        primaryQuery: '("Sovereign Gold Bond" OR "RBI SGB") (redemption OR interest OR price OR tranche)',
        shortName: rawName || 'Sovereign Gold Bond',
        cleanSymbol: rawSymbol,
      };
    }

    const isSingleCommonWord = rawName.length > 0 && !rawName.includes(' ') && rawName.length <= 8;
    const rawNameWithType = String(h.name || '')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const namePart = isSingleCommonWord
      ? rawNameWithType && rawNameWithType !== rawName
        ? `("${rawNameWithType}" OR ("${rawName}" (stock OR share OR earnings OR investor OR valuation)))`
        : `("${rawName}" (stock OR share OR earnings OR investor))`
      : rawName.length >= 3
        ? `"${rawName}"`
        : '';
    const isShortOrAmbiguousSym =
      !rawSymbol ||
      rawSymbol.length < 3 ||
      /^(EMBASSY|NEXUS|GOLD|INDIA|OIL|GAS|POWER|BANK|BOND|CASH|FUND|REIT|INVIT|NPS|EPF)$/i.test(
        rawSymbol,
      );
    const symPart =
      !isShortOrAmbiguousSym && /^[A-Z0-9&-]{3,15}$/i.test(rawSymbol) ? `"${rawSymbol}"` : '';

    const subject =
      [namePart, symPart].filter(Boolean).join(' OR ') ||
      (rawSymbol ? `"${rawSymbol}"` : `"${h.name || 'investment'}"`);
    const primaryQuery =
      symPart && !namePart
        ? `${subject} (stock OR share OR earnings OR dividend)`
        : `(${subject})`;
    return { primaryQuery, shortName: rawName || String(h.name || ''), cleanSymbol: rawSymbol };
  };

  const INDIA_SITE_DOMAINS = [
    'moneycontrol.com',
    'economictimes.indiatimes.com',
    'livemint.com',
    'business-standard.com',
    'cnbctv18.com',
    'financialexpress.com',
    'ndtvprofit.com',
    'groww.in',
    'screener.in',
    'trendlyne.com',
    'goodreturns.in',
    'valueresearchonline.com',
    'thehindubusinessline.com',
    'zeebiz.com',
    'businesstoday.in',
    'nseindia.com',
    'bseindia.com',
    'amfiindia.com',
    'npstrust.org.in',
    'epfindia.gov.in',
    'rbi.org.in',
  ];

  const INDIA_SITES_QUERY = `(${INDIA_SITE_DOMAINS.map((d) => `site:${d}`).join(' OR ')})`;

  const isIndiaSiteUrl = (urlStr?: string): boolean => {
    if (!urlStr || !urlStr.startsWith('http')) return false;
    try {
      const host = new URL(urlStr).hostname.toLowerCase();
      if (host === 'news.google.com') return true;
      return INDIA_SITE_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
    } catch {
      return false;
    }
  };

  const parseIndianDisplayDate = (raw?: string): string => {
    if (!raw) return '';
    const cleaned = raw.split('|')[0].trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) return cleaned;
    const parsed = new Date(`${cleaned} UTC`);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
    return cleaned;
  };

  interface MoneycontrolDividendItem {
    exDate: string;
    announceDate: string;
    amount: number;
    dividendType: string;
    remarks: string;
    scId: string;
    sourceUrl: string;
  }

  interface MoneycontrolAnnouncementItem {
    title: string;
    publishedDate: string;
    exchangeSource: string;
    summary: string;
    sourceUrl: string;
  }

  const fetchMoneycontrolCorporateActions = async (h: {
    name?: string;
    symbol?: string;
    assetClass?: string;
    geography?: string;
    currency?: string;
    exchange?: string;
  }): Promise<{ dividends: MoneycontrolDividendItem[]; announcements: MoneycontrolAnnouncementItem[] }> => {
    if (
      ['NPS', 'EPF', 'MUTUAL_FUND', 'US_EQUITY', 'GLOBAL_EQUITY'].includes(h.assetClass || '') ||
      (h.geography && h.geography !== 'INDIA' && h.currency !== 'INR')
    ) {
      return { dividends: [], announcements: [] };
    }

    try {
      const { cleaned: rawSym } = normalizeHoldingSymbol(h.symbol || '');
      const baseSym = rawSym.replace(/\.(NS|BO)$/i, '').replace(/-(EQ|BE|BZ|SM|ST|BL|IL)$/i, '');
      const nameTokens = normalizeCompanyMatchText(h.name || '');
      const queries = Array.from(
        new Set(
          [baseSym, (h.name || '').replace(/\([^)]*\)/g, ' ').trim()]
            .map((q) => q.trim())
            .filter((q) => q.length >= 2),
        ),
      );

      let matchedScId = '';
      for (const q of queries) {
        const searchUrl = `https://www.moneycontrol.com/mccode/common/autosuggestion_solr.php?classic=true&query=${encodeURIComponent(q)}&type=1&format=json`;
        const resp = await fetch(searchUrl, {
          cache: 'no-store',
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(4000),
        });
        if (!resp.ok) continue;
        const items = (await resp.json()) as Array<{
          sc_id?: string;
          name?: string;
          pdt_dis_nm?: string;
        }>;
        if (!Array.isArray(items)) continue;

        for (const item of items.slice(0, 6)) {
          const scId = (item.sc_id || '').trim();
          if (!scId) continue;
          const spanText = (item.pdt_dis_nm || '').match(/<span>(.*?)<\/span>/i)?.[1] || '';
          const tags = spanText
            .split(',')
            .map((t) => t.trim().toUpperCase())
            .filter(Boolean);

          const exactTagMatch =
            (baseSym.length >= 2 && tags.includes(baseSym)) ||
            (String(h.symbol || '').trim().length === 12 &&
              tags.includes(String(h.symbol || '').trim().toUpperCase()));

          let nameMatch = false;
          if (!exactTagMatch && nameTokens.length > 0) {
            const itemTokens = new Set(normalizeCompanyMatchText(item.name || ''));
            const hits = nameTokens.filter((t) => itemTokens.has(t)).length;
            nameMatch =
              itemTokens.has(nameTokens[0]) &&
              hits >= Math.min(2, nameTokens.length) &&
              hits / nameTokens.length >= 0.65;
          }

          if (exactTagMatch || nameMatch) {
            matchedScId = scId;
            break;
          }
        }
        if (matchedScId) break;
      }

      if (!matchedScId) return { dividends: [], announcements: [] };

      const [divResp, annResp] = await Promise.all([
        fetch(
          `https://api.moneycontrol.com/mcapi/v1/stock/corporate-action?scId=${encodeURIComponent(matchedScId)}&section=d&deviceType=W`,
          {
            cache: 'no-store',
            headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.moneycontrol.com/' },
            signal: AbortSignal.timeout(4500),
          },
        ).catch(() => null),
        fetch(
          `https://api.moneycontrol.com/mcapi/v1/stock/corporate-action?scId=${encodeURIComponent(matchedScId)}&section=an&deviceType=W`,
          {
            cache: 'no-store',
            headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.moneycontrol.com/' },
            signal: AbortSignal.timeout(4500),
          },
        ).catch(() => null),
      ]);

      const dividends: MoneycontrolDividendItem[] = [];
      if (divResp && divResp.ok) {
        const dJson = (await divResp.json()) as {
          success?: number;
          data?: {
            dividends?: Array<{
              announce_date?: string;
              dividend_type?: string;
              effective_date?: string;
              remarks?: string;
              dividend_amount?: string | number;
            }>;
          };
        };
        const list = dJson?.data?.dividends ?? [];
        for (const row of list.slice(0, 3)) {
          const amt = Number(row.dividend_amount);
          const exDate = parseIndianDisplayDate(row.effective_date) || parseIndianDisplayDate(row.announce_date);
          if (!exDate) continue;
          dividends.push({
            exDate,
            announceDate: parseIndianDisplayDate(row.announce_date),
            amount: Number.isFinite(amt) ? amt : 0,
            dividendType: String(row.dividend_type || 'Dividend').trim(),
            remarks: String(row.remarks || '').trim(),
            scId: matchedScId,
            sourceUrl: `https://www.moneycontrol.com/company-facts/stock-price/${encodeURIComponent(matchedScId)}`,
          });
        }
      }

      const announcements: MoneycontrolAnnouncementItem[] = [];
      if (annResp && annResp.ok) {
        const aJson = (await annResp.json()) as {
          success?: number;
          data?: {
            announcement?: Array<{
              heading?: string;
              summary?: string;
              shortsummary?: string;
              source?: string;
              creationtime?: string;
              link?: string;
              attachment_url?: string;
            }>;
          };
        };
        const list = aJson?.data?.announcement ?? [];
        for (const row of list.slice(0, 4)) {
          const heading = String(row.heading || 'Corporate Filing').trim();
          const summary = String(row.summary || row.shortsummary || '').trim();
          const publishedDate = parseIndianDisplayDate(row.creationtime) || new Date().toISOString().slice(0, 10);
          const preferredUrl =
            isIndiaSiteUrl(row.link)
              ? row.link!
              : isIndiaSiteUrl(row.attachment_url)
                ? row.attachment_url!
                : `https://www.moneycontrol.com`;
          announcements.push({
            title: summary && heading.length < 25 ? `${heading}: ${summary.slice(0, 90)}` : heading,
            publishedDate,
            exchangeSource: `Moneycontrol / ${String(row.source || 'NSE/BSE')}`,
            summary: summary || heading,
            sourceUrl: preferredUrl,
          });
        }
      }

      return { dividends, announcements };
    } catch {
      return { dividends: [], announcements: [] };
    }
  };

  const fetchIndiaNewsRss = async (
    query: string,
    maxItems = 5,
  ): Promise<RssHeadlineItem[]> => {
    try {
      const fullQuery = `${query} ${INDIA_SITES_QUERY}`;
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(fullQuery)}&hl=en-IN&gl=IN&ceid=IN:en`;
      const resp = await fetch(url, {
        cache: 'no-store',
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(4500),
      });
      if (!resp.ok) return [];
      const xml = await resp.text();
      const items: RssHeadlineItem[] = [];
      const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
      let match: RegExpExecArray | null;
      while ((match = itemRegex.exec(xml)) !== null) {
        const block = match[1];
        const rawTitle = extractRssTag(block, 'title');
        const link = extractRssTag(block, 'link');
        const pubDate = formatRssPubDate(extractRssTag(block, 'pubDate'));
        const sourceName = extractRssTag(block, 'source') || 'Indian Market News';
        const sourceUrlMatch = block.match(/<source[^>]*url="([^"]+)"/i);
        const sourceOriginUrl = sourceUrlMatch?.[1] || '';
        if (sourceOriginUrl && !isIndiaSiteUrl(sourceOriginUrl)) {
          continue;
        }
        const cleanTitle =
          sourceName && rawTitle.endsWith(` - ${sourceName}`)
            ? rawTitle.slice(0, -(` - ${sourceName}`.length)).trim()
            : rawTitle;
        const isNoisyTitle =
          !cleanTitle ||
          /[a-z]\+[a-z]/i.test(cleanTitle) ||
          /^(Business News Live|Share Market News|Markets Live|Stock Market Today|Sensex Today|Nifty Today|Read Latest Finance News)/i.test(
            cleanTitle,
          ) ||
          /Regular Growth$/i.test(cleanTitle);
        if (!isNoisyTitle && link) {
          items.push({
            title: cleanTitle,
            publishedDate: pubDate,
            sourceName,
            sourceUrl: link,
          });
        }
        if (items.length >= maxItems) break;
      }
      return items;
    } catch {
      return [];
    }
  };

  app.post('/api/portfolio/updates-pulse', async (req: Request, res: Response) => {
    try {
      const { holdings } = req.body as {
        holdings?: Array<{
          id: string;
          name: string;
          symbol: string;
          assetClass: string;
          geography: string;
          dividendCutoffDate?: string;
          dividendValue?: number;
        }>;
      };

      const items = Array.isArray(holdings) ? holdings.slice(0, 35) : [];
      const todayMs = Date.now();

      const pulses = await Promise.all(
        items.map(async (h) => {
          const { primaryQuery } = buildNewsQueryBase(h);
          const contextSuffix = ['NPS', 'EPF'].includes(h.assetClass)
            ? ''
            : ['REIT', 'INVIT'].includes(h.assetClass)
              ? ' (REIT OR InvIT OR distribution OR dividend OR earnings OR stock)'
              : h.assetClass === 'MUTUAL_FUND'
                ? ' ("mutual fund" OR NAV OR AUM OR returns)'
                : ' (stock OR share OR dividend OR earnings OR results)';
          const recentHeadlines = await fetchIndiaNewsRss(`${primaryQuery}${contextSuffix}`, 4);

          const cutoffMs = h.dividendCutoffDate ? Date.parse(h.dividendCutoffDate) : NaN;
          const cutoffNear =
            Number.isFinite(cutoffMs) &&
            cutoffMs >= todayMs - 30 * 86400 * 1000 &&
            cutoffMs <= todayMs + 60 * 86400 * 1000;

          const hasDividendHeadline = recentHeadlines.some((item) =>
            /\b(dividend|ex-dividend|record date|payout|distribution|interim dividend|final dividend|reit.*distribution|invit.*distribution|interest rate|coupon)\b/i.test(
              item.title,
            ),
          );

          const recentNewsItems = recentHeadlines.filter((item) => {
            const pubMs = item.publishedDate ? Date.parse(item.publishedDate) : NaN;
            return !Number.isFinite(pubMs) || todayMs - pubMs <= 45 * 86400 * 1000;
          });

          const hasDividendAlert = Boolean(cutoffNear || hasDividendHeadline);
          const hasNewsAlert = recentNewsItems.length > 0;

          return {
            holdingId: h.id,
            hasDividendAlert,
            hasNewsAlert,
            headlineCount: recentHeadlines.length,
            latestHeadline: recentHeadlines[0]?.title || '',
            latestDate: recentHeadlines[0]?.publishedDate || '',
          };
        }),
      );

      res.json({ pulses });
    } catch (err) {
      const info = getHttpErrorInfo(err);
      res.status(info.status).json({ error: info.message });
    }
  });

  app.post('/api/portfolio/holding-updates', async (req: Request, res: Response) => {
    try {
      const { holding } = req.body as {
        holding?: {
          id?: string;
          name?: string;
          symbol?: string;
          assetClass?: string;
          geography?: string;
          currency?: string;
          exchange?: string;
          quantity?: number;
          avgCost?: number;
          currentPrice?: number;
          couponRate?: number;
          dividendCutoffDate?: string;
          dividendValue?: number;
          notes?: string;
        };
      };

      if (!holding || !holding.name) {
        res.status(400).json({ error: 'Holding details are required.' });
        return;
      }

      const todayDate = new Date().toISOString().slice(0, 10);
      const { primaryQuery, shortName, cleanSymbol } = buildNewsQueryBase(holding);

      const dividendQuery = `${primaryQuery} (dividend OR "ex-dividend" OR "record date" OR payout OR distribution OR coupon OR "interest rate")`;
      const newsQuery = ['NPS', 'EPF'].includes(holding.assetClass || '')
        ? primaryQuery
        : ['REIT', 'INVIT'].includes(holding.assetClass || '')
          ? `${primaryQuery} (REIT OR InvIT OR distribution OR dividend OR earnings OR NSE OR BSE)`
          : holding.assetClass === 'MUTUAL_FUND'
            ? `${primaryQuery} ("mutual fund" OR NAV OR AUM OR returns OR SEBI)`
            : `${primaryQuery} (stock OR share OR earnings OR dividend OR results OR NSE OR BSE OR SEBI)`;

      const [mcActions, dividendRss, newsRss] = await Promise.all([
        fetchMoneycontrolCorporateActions(holding),
        fetchIndiaNewsRss(dividendQuery, 5),
        fetchIndiaNewsRss(newsQuery, 6),
      ]);

      const qty = Number(holding.quantity ?? 0);
      const sourcesMap = new Map<string, { title: string; uri: string }>();
      for (const a of mcActions.announcements) {
        if (isIndiaSiteUrl(a.sourceUrl) && !sourcesMap.has(a.sourceUrl) && sourcesMap.size < 8) {
          sourcesMap.set(a.sourceUrl, { title: `${a.exchangeSource}: ${a.title.slice(0, 60)}`, uri: a.sourceUrl });
        }
      }
      for (const r of [...dividendRss, ...newsRss]) {
        if (isIndiaSiteUrl(r.sourceUrl) && !sourcesMap.has(r.sourceUrl) && sourcesMap.size < 8) {
          sourcesMap.set(r.sourceUrl, { title: `${r.sourceName}: ${r.title}`, uri: r.sourceUrl });
        }
      }

      const buildIndiaDividends = () => {
        const list: Array<{
          title: string;
          cutoffOrExDate: string;
          amountOrRate: string;
          status: string;
          summary: string;
          sourceName: string;
          sourceUrl?: string;
        }> = [];

        for (const d of mcActions.dividends.slice(0, 3)) {
          const estTotal = qty > 0 && d.amount > 0 ? Number((d.amount * qty).toFixed(2)) : 0;
          const isUpcoming = d.exDate >= todayDate;
          list.push({
            title: `${d.dividendType} Dividend`,
            cutoffOrExDate: d.exDate,
            amountOrRate: d.amount > 0 ? `INR ${d.amount.toLocaleString('en-IN')} / unit` : d.remarks || 'See filing',
            status: isUpcoming ? 'Upcoming' : 'Ex-Date Recorded',
            summary:
              estTotal > 0
                ? `${d.remarks || `${d.dividendType} dividend of INR ${d.amount}/unit`} (~INR ${estTotal.toLocaleString('en-IN')} on your ${qty} units).`
                : d.remarks || `Announced ${d.announceDate || d.exDate}.`,
            sourceName: 'Moneycontrol (NSE/BSE)',
            sourceUrl: d.sourceUrl,
          });
        }

        if (list.length < 3) {
          const strictDividendRss = dividendRss.filter((r) =>
            /\b(dividend|ex-dividend|record date|cutoff|payout|distribution|interim dividend|final dividend|coupon|interest rate|yield)\b/i.test(
              r.title,
            ),
          );
          for (const r of strictDividendRss) {
            if (list.length >= 3) break;
            list.push({
              title: r.title,
              cutoffOrExDate: r.publishedDate || 'Recent',
              amountOrRate: 'See announcement',
              status: 'India Press Update',
              summary: `Reported by ${r.sourceName}${r.publishedDate ? ` on ${r.publishedDate}` : ''}.`,
              sourceName: r.sourceName,
              sourceUrl: r.sourceUrl,
            });
          }
        }
        return list.slice(0, 3);
      };

      const buildIndiaNews = () => {
        const combined: Array<{
          title: string;
          publishedDate: string;
          sourceName: string;
          sourceUrl: string;
          summary: string;
          category: string;
        }> = [];

        for (const n of newsRss.slice(0, 3)) {
          combined.push({
            title: n.title,
            publishedDate: n.publishedDate || todayDate,
            sourceName: n.sourceName,
            sourceUrl: n.sourceUrl,
            summary: `Covered by ${n.sourceName} for ${shortName || holding.name}.`,
            category: 'India Market News',
          });
        }

        for (const a of mcActions.announcements) {
          if (combined.length >= 3) break;
          combined.push({
            title: a.title,
            publishedDate: a.publishedDate || todayDate,
            sourceName: a.exchangeSource,
            sourceUrl: a.sourceUrl,
            summary: a.summary.slice(0, 220),
            category: 'NSE/BSE Filing',
          });
        }

        return combined.slice(0, 3);
      };

      // Enrich with a fast single-attempt Gemini synthesis grounded strictly in India sources
      if (process.env.GEMINI_API_KEY) {
        try {
          const ai = getGeminiClient();
          const hasLiveInputs =
            mcActions.dividends.length > 0 ||
            mcActions.announcements.length > 0 ||
            dividendRss.length > 0 ||
            newsRss.length > 0;

          const prompt = `Today's date is ${todayDate}.
You MUST gather and summarize dividend/distribution announcements and top 2 to 3 news items STRICTLY from INDIA websites only (Moneycontrol, Economic Times, Livemint, Business Standard, CNBC-TV18, Financial Express, NDTV Profit, Groww, Screener, Trendlyne, NSE India, BSE India, RBI, EPFO, PFRDA).
NEVER cite or use non-Indian US/foreign websites (no Yahoo Finance, no Motley Fool, no Nasdaq, no Reuters/Bloomberg US links).

User Holding:
- Name: ${holding.name}
- Symbol: ${holding.symbol || cleanSymbol}
- Asset Class: ${holding.assetClass || 'OTHER'}
- Exchange / Currency: ${holding.exchange || 'INDIA'} / ${holding.currency || 'INR'}
- Quantity Held: ${qty}
- Recorded Dividend Cutoff Date: ${holding.dividendCutoffDate || 'None'}
- Recorded Dividend Value: ${holding.dividendValue ?? 0} ${holding.currency || 'INR'}

Moneycontrol NSE/BSE Dividend Records:
${JSON.stringify(mcActions.dividends, null, 2)}

Moneycontrol NSE/BSE Corporate Filings:
${JSON.stringify(mcActions.announcements, null, 2)}

India Financial Media Dividend Headlines:
${JSON.stringify(dividendRss, null, 2)}

India Financial Media Top News Headlines:
${JSON.stringify(newsRss, null, 2)}

Return ONLY valid JSON (no markdown fence):
{
  "dividendAnnouncements": [
    {
      "title": "...",
      "cutoffOrExDate": "YYYY-MM-DD",
      "amountOrRate": "e.g. INR 6.00 / share",
      "status": "Upcoming | Ex-Date Recorded | India Press Update | Distribution | Coupon",
      "summary": "Concise 1-sentence note mentioning total payout for ${qty} units when applicable.",
      "sourceName": "Indian publication or Moneycontrol (NSE/BSE)",
      "sourceUrl": "https://..."
    }
  ],
  "topNews": [
    {
      "title": "...",
      "publishedDate": "YYYY-MM-DD",
      "sourceName": "Indian publication or NSE/BSE Filing",
      "sourceUrl": "https://...",
      "summary": "1-2 crisp sentences explaining investor relevance.",
      "category": "Earnings | Dividend | Expansion | Regulatory | Corporate Filing"
    }
  ]
}`;

          const interaction = await Promise.race([
            ai.interactions.create({
              model: 'gemini-4-hydrogen',
              input: prompt,
              ...(hasLiveInputs ? {} : { tools: [{ type: 'google_search' as const }] }),
              store: false,
            }),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('Gemini timeout')), 6000),
            ),
          ]);

          const rawText = interaction.output_text || '';
          if (rawText.trim()) {
            const parsed = extractJsonFromText<{
              dividendAnnouncements?: Array<{
                title?: string;
                cutoffOrExDate?: string;
                amountOrRate?: string;
                status?: string;
                summary?: string;
                sourceName?: string;
                sourceUrl?: string;
              }>;
              topNews?: Array<{
                title?: string;
                publishedDate?: string;
                sourceName?: string;
                sourceUrl?: string;
                summary?: string;
                category?: string;
              }>;
            }>(rawText);

            for (const step of interaction.steps ?? []) {
              if (step.type === 'model_output') {
                for (const block of step.content ?? []) {
                  if (block.type === 'text') {
                    for (const ann of block.annotations ?? []) {
                      if (
                        ann.type === 'url_citation' &&
                        ann.url &&
                        isIndiaSiteUrl(ann.url) &&
                        !sourcesMap.has(ann.url)
                      ) {
                        sourcesMap.set(ann.url, {
                          title: ann.title || ann.url,
                          uri: ann.url,
                        });
                      }
                    }
                  }
                }
              }
            }

            const dividendAnnouncements =
              Array.isArray(parsed.dividendAnnouncements) && parsed.dividendAnnouncements.length > 0
                ? parsed.dividendAnnouncements.slice(0, 3).map((d) => ({
                    title: String(d.title || 'Dividend / Distribution Update'),
                    cutoffOrExDate: String(d.cutoffOrExDate || 'N/A'),
                    amountOrRate: String(d.amountOrRate || 'See announcement'),
                    status: String(d.status || 'Announcement'),
                    summary: String(d.summary || ''),
                    sourceName: String(d.sourceName || 'Moneycontrol (NSE/BSE)'),
                    sourceUrl: isIndiaSiteUrl(d.sourceUrl) ? d.sourceUrl : undefined,
                  }))
                : buildIndiaDividends();

            const topNews =
              Array.isArray(parsed.topNews) && parsed.topNews.length > 0
                ? parsed.topNews.slice(0, 3).map((n) => ({
                    title: String(n.title || 'Investment Update'),
                    publishedDate: String(n.publishedDate || todayDate),
                    sourceName: String(n.sourceName || 'Indian Market News'),
                    sourceUrl: isIndiaSiteUrl(n.sourceUrl)
                      ? String(n.sourceUrl)
                      : newsRss[0]?.sourceUrl || mcActions.announcements[0]?.sourceUrl || '',
                    summary: String(n.summary || ''),
                    category: String(n.category || 'India News'),
                  }))
                : buildIndiaNews();

            res.json({
              holdingId: holding.id || '',
              symbol: holding.symbol || '',
              name: holding.name,
              fetchedAt: new Date().toISOString(),
              dividendAnnouncements,
              topNews,
              sources: Array.from(sourcesMap.values()).slice(0, 8),
            });
            return;
          }
        } catch (geminiErr) {
          if (
            mcActions.dividends.length === 0 &&
            mcActions.announcements.length === 0 &&
            dividendRss.length === 0 &&
            newsRss.length === 0
          ) {
            const info = getHttpErrorInfo(geminiErr);
            res.status(info.status).json({ error: info.message });
            return;
          }
        }
      }

      res.json({
        holdingId: holding.id || '',
        symbol: holding.symbol || '',
        name: holding.name,
        fetchedAt: new Date().toISOString(),
        dividendAnnouncements: buildIndiaDividends(),
        topNews: buildIndiaNews(),
        sources: Array.from(sourcesMap.values()).slice(0, 8),
      });
    } catch (err) {
      const info = getHttpErrorInfo(err);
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
