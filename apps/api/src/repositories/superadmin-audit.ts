import { and, desc, eq, gte, lt, or, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { AuditOrigin } from "@menucito/shared";
import { ownerAccounts, restaurants, superadminAudit, type NewSuperadminAuditRow, type SuperadminAuditRow } from "../db/schema";

export interface ListAuditFilter {
  accountId?: string;
  origin?: AuditOrigin;
  fromMs?: number;
  cursor?: { at: number; id: string };
  limit: number;
}

export interface AuditEntryRecord {
  row: SuperadminAuditRow;
  accountName: string | null;
  restaurantName: string | null;
}

/** Append-only repository for `superadmin_audit` (spec 27). Never updates or deletes rows. */
export interface SuperadminAuditRepository {
  insert(row: NewSuperadminAuditRow): Promise<void>;
  list(filter: ListAuditFilter): Promise<{ records: AuditEntryRecord[]; hasMore: boolean }>;
}

export function createSuperadminAuditRepository(d1: D1Database): SuperadminAuditRepository {
  const db = drizzle(d1);

  return {
    async insert(row) {
      await db.insert(superadminAudit).values(row);
    },

    async list(filter) {
      const conditions: SQL[] = [];
      if (filter.accountId) conditions.push(eq(superadminAudit.accountId, filter.accountId));
      if (filter.origin) conditions.push(eq(superadminAudit.origin, filter.origin));
      if (filter.fromMs !== undefined) conditions.push(gte(superadminAudit.at, new Date(filter.fromMs)));
      if (filter.cursor) {
        const cursorDate = new Date(filter.cursor.at);
        conditions.push(
          or(
            lt(superadminAudit.at, cursorDate),
            and(eq(superadminAudit.at, cursorDate), lt(superadminAudit.id, filter.cursor.id)),
          )!,
        );
      }

      const rows = await db
        .select({
          row: superadminAudit,
          restaurantName: restaurants.name,
        })
        .from(superadminAudit)
        .leftJoin(restaurants, eq(restaurants.id, superadminAudit.restaurantId))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(superadminAudit.at), desc(superadminAudit.id))
        .limit(filter.limit + 1)
        .all();

      const hasMore = rows.length > filter.limit;
      const pageRows = hasMore ? rows.slice(0, filter.limit) : rows;

      // Resolve account display names (first locale name per accountId) in a single query.
      const accountIds = [...new Set(pageRows.map((entry) => entry.row.accountId))];
      const accountNames = new Map<string, string>();
      if (accountIds.length > 0) {
        const localeRows = await db
          .select({ accountId: restaurants.accountId, name: restaurants.name })
          .from(restaurants)
          .innerJoin(ownerAccounts, eq(ownerAccounts.id, restaurants.accountId))
          .all();
        for (const loc of localeRows) {
          if (!accountNames.has(loc.accountId)) accountNames.set(loc.accountId, loc.name);
        }
      }

      return {
        records: pageRows.map((entry) => ({
          row: entry.row,
          accountName: accountNames.get(entry.row.accountId) ?? null,
          restaurantName: entry.restaurantName,
        })),
        hasMore,
      };
    },
  };
}
