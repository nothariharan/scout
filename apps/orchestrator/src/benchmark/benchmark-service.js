// benchmark-service.js
// Area price benchmark with an in-memory TTL cache (shared quota — don't hit
// Tavily once per call). Returns the "going rate" effective monthly cost used
// both as a negotiation anchor and as the red-flag baseline.

import { fetchAreaRentData } from './tavily-client.js';

// Limit how long new callers join a slow lookup without cancelling a valid late reply.
const JOIN_WINDOW_MS = 1000;

/**
 * @param {object} [opts]
 * @param {Function} [opts.client] - injectable fetcher (for tests/demo)
 * @param {number}   [opts.ttlMs] - cache lifetime
 * @param {boolean}  [opts.sharePending] - opt in when consumers can safely finish together
 * @param {Object}   [opts.fallbackByPincode] - pincode -> effective monthly cost
 */
export function createBenchmarkService({
  client = fetchAreaRentData,
  ttlMs = 1000 * 60 * 60,
  sharePending = false,
  fallbackByPincode = {},
} = {}) {
  const cache = new Map();

  function keyOf({ area, city, pincode, country = 'india' }, dealType) {
    return JSON.stringify([dealType, country, pincode ?? '', (area ?? '').toLowerCase(), (city ?? '').toLowerCase()]);
  }

  async function lookup(location, dealType) {
    const raw = await client({ ...location, dealType });
    return summarize(raw, location, fallbackByPincode);
  }

  async function getBenchmark(location = {}, dealType = 'pg') {
    if (ttlMs <= 0) return lookup(location, dealType);
    const key = keyOf(location, dealType);
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.pending ? { ...(await hit.pending) } : hit.value;
    }

    const entry = { pending: lookup(location, dealType), expiresAt: Date.now() + JOIN_WINDOW_MS };
    if (sharePending) cache.set(key, entry);
    try {
      const value = await entry.pending;
      if (!sharePending || cache.get(key) === entry) cache.set(key, { value, expiresAt: Date.now() + ttlMs });
      return value;
    } catch (error) {
      if (cache.get(key) === entry) cache.delete(key);
      throw error;
    }
  }

  return { getBenchmark };
}

/**
 * Reduce raw search results to a single benchmark number. Prefers parsed real
 * prices; falls back to a configured per-pincode estimate so the pipeline still
 * runs in a demo without Tavily.
 */
function summarize(raw, location, fallbackByPincode) {
  const fallback = fallbackByPincode[location.pincode] ?? null;
  const parsed = raw.available ? parseBenchmark(raw) : null;
  const effective = parsed ?? fallback;

  return {
    effective_monthly: effective,
    source: parsed != null ? 'tavily' : fallback != null ? 'fallback_estimate' : 'unavailable',
    sample_size: raw.available ? raw.results?.length ?? 0 : 0,
    fetched_at: new Date().toISOString(),
  };
}

/** Parse a median monthly price from Tavily's synthesized answer + result text. */
function parseBenchmark(raw) {
  const text = [raw.answer, ...(raw.results ?? []).map((r) => r.content ?? '')].join(' ');
  const prices = extractMonthlyPrices(text);
  return prices.length > 0 ? median(prices) : null;
}

// Pull plausible monthly rent figures: currency-prefixed (₹/Rs/INR 12,000) or
// suffixed (12000 per month). Filter to a sane rent band to drop stray numbers.
function extractMonthlyPrices(text) {
  const prices = [];
  const re = /(?:₹|rs\.?|inr)\s*([0-9][0-9,]{2,})|([0-9][0-9,]{3,})\s*(?:per month|\/month|monthly|p\.?m\.?)/gi;
  let match;
  while ((match = re.exec(text)) !== null) {
    const digits = (match[1] ?? match[2] ?? '').replace(/,/g, '');
    const value = Number(digits);
    if (Number.isFinite(value) && value >= 3000 && value <= 200000) prices.push(value);
  }
  return prices;
}

function median(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 100) / 100;
}
