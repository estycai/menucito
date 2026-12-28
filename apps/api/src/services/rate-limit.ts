import { PLACES_DAILY_LIMIT_PER_RESTAURANT, localDateKey, localDayRange } from "@menucito/shared";
import { createRateLimitsRepository, type RateLimitsRepository } from "../repositories/rate-limits";
import { PlacesDailyLimitError, RateLimitedError } from "./errors";

export interface RateLimitPolicy {
  /** Most requests one key may make per window. */
  limit: number;
  windowMs: number;
}

/**
 * Address search of the menu: every call is billed by Google, so each IP gets 30 calls per menu every
 * 10 minutes (a diner searching, picking and moving the pin a few times uses well under that).
 */
export const PLACES_RATE_LIMIT: RateLimitPolicy = { limit: 30, windowMs: 10 * 60_000 };

/** Public coupon validation: 10 checks per minute per IP to prevent code guessing (spec 28a). */
export const COUPON_RATE_LIMIT: RateLimitPolicy = { limit: 10, windowMs: 60_000 };

/** Warn once per restaurant per day when usage hits 80% of the daily cap. */
const PLACES_DAILY_WARN_RATIO = 0.8;

export const placesDailyKey = (slug: string, date: string) => `places-day:${slug}:${date}`;

export interface RateLimiter {
  /** Counts one request of `key`; throws `RateLimitedError` once the key is over the limit. */
  consume(key: string): Promise<void>;
}

/**
 * Fixed-window limiter over D1. The Workers Rate Limiting binding only supports 10 or 60 second
 * periods and counts per location, so it cannot express "30 per 10 minutes".
 */
export function createRateLimiter(
  repo: RateLimitsRepository,
  policy: RateLimitPolicy,
  now: () => number = () => Date.now(),
): RateLimiter {
  return {
    async consume(key) {
      const windowStart = Math.floor(now() / policy.windowMs) * policy.windowMs;
      const count = await repo.hit(key, windowStart);
      if (count > policy.limit) throw new RateLimitedError();
    },
  };
}

export function placesRateLimiterFor(db: D1Database): RateLimiter {
  return createRateLimiter(createRateLimitsRepository(db), PLACES_RATE_LIMIT);
}

export function couponRateLimiterFor(db: D1Database): RateLimiter {
  return createRateLimiter(createRateLimitsRepository(db), COUPON_RATE_LIMIT);
}

export interface DailyPlacesLimiter {
  /** Counts one public Places/Geocoding call for `slug` today (Buenos Aires calendar day). */
  consume(slug: string): Promise<void>;
  /** True when `slug` has reached or exceeded today's cap (manual address fallback is allowed). */
  isLimitReached(slug: string): Promise<boolean>;
}

/**
 * Daily per-restaurant limiter for public Places/Geocoding endpoints. Stores `dayEnd` as
 * `windowStart` so the shorter 10-minute IP limiter never prunes an active day's counter, while
 * pruning rows older than `dayStart` cleans up expired days.
 */
export function createDailyPlacesLimiter(
  repo: RateLimitsRepository,
  limit = PLACES_DAILY_LIMIT_PER_RESTAURANT,
  now: () => number = () => Date.now(),
  warn: (message: string, meta: { slug: string; date: string }) => void = console.warn,
): DailyPlacesLimiter {
  const todayWindow = () => {
    const date = localDateKey(now());
    const [dayStart, dayEnd] = localDayRange(date);
    return { date, dayStart, dayEnd };
  };

  return {
    async consume(slug) {
      const { date, dayStart, dayEnd } = todayWindow();
      const count = await repo.hit(placesDailyKey(slug, date), dayEnd, dayStart);
      const warnAt = Math.floor(limit * PLACES_DAILY_WARN_RATIO);
      if (warnAt > 0 && count === warnAt) {
        warn("[places] daily limit 80%", { slug, date });
      }
      if (count > limit) throw new PlacesDailyLimitError();
    },

    async isLimitReached(slug) {
      const { date, dayEnd } = todayWindow();
      const count = await repo.read(placesDailyKey(slug, date), dayEnd);
      return count >= limit;
    },
  };
}

export function placesDailyLimiterFor(db: D1Database): DailyPlacesLimiter {
  return createDailyPlacesLimiter(createRateLimitsRepository(db));
}
