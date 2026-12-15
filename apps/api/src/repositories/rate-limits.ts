import { and, eq, lt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { rateLimits } from "../db/schema";

export interface RateLimitsRepository {
  /**
   * Counts one request of `key` in the window keyed by `windowStart` (epoch ms) and returns the
   * count so far in that window. A key last seen in an older window starts again at 1. Rows with
   * `windowStart < pruneBefore` (defaults to `windowStart`) are deleted in the same batch.
   */
  hit(key: string, windowStart: number, pruneBefore?: number): Promise<number>;
  /** Current count of `key` in `windowStart`, or `0` if absent or from another window. */
  read(key: string, windowStart: number): Promise<number>;
}

export function createRateLimitsRepository(d1: D1Database): RateLimitsRepository {
  const db = drizzle(d1);

  return {
    async hit(key, windowStart, pruneBefore = windowStart) {
      const [, counted] = await db.batch([
        db.delete(rateLimits).where(lt(rateLimits.windowStart, pruneBefore)),
        // One atomic upsert: concurrent requests of the same key never lose a count.
        db
          .insert(rateLimits)
          .values({ key, windowStart, count: 1 })
          .onConflictDoUpdate({
            target: rateLimits.key,
            set: {
              count: sql`CASE WHEN ${rateLimits.windowStart} = excluded.window_start THEN ${rateLimits.count} + 1 ELSE 1 END`,
              windowStart: sql`excluded.window_start`,
            },
          })
          .returning({ count: rateLimits.count }),
      ]);
      return counted[0]?.count ?? 1;
    },

    async read(key, windowStart) {
      const row = await db
        .select({ count: rateLimits.count })
        .from(rateLimits)
        .where(and(eq(rateLimits.key, key), eq(rateLimits.windowStart, windowStart)))
        .get();
      return row?.count ?? 0;
    },
  };
}
