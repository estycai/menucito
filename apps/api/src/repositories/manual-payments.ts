import { and, desc, eq, isNotNull, lte } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  manualPayments,
  ownerAccounts,
  type ManualPaymentRow,
  type NewManualPaymentRow,
  type OwnerAccountRow,
} from "../db/schema";

export interface ManualPaymentsRepository {
  /** Inserts the manual payment and updates `owner_accounts.manual_paid_until` + `extra_locales` in one batch. */
  recordPaymentAndUpdateAccount(
    payment: NewManualPaymentRow,
    accountUpdate: { manualPaidUntil: Date; extraLocales: number; updatedAt: Date },
  ): Promise<ManualPaymentRow>;
  listByAccount(accountId: string): Promise<ManualPaymentRow[]>;
  /** Accounts whose manual paid period has expired (`manual_paid_until <= now`). */
  listExpiredManualAccounts(now: Date): Promise<OwnerAccountRow[]>;
  /** Clears `manual_paid_until` and resets `extra_locales = 0` when a manual plan expires. */
  clearManualPlan(accountId: string, updatedAt: Date): Promise<void>;
}

export function createManualPaymentsRepository(d1: D1Database): ManualPaymentsRepository {
  const db = drizzle(d1);

  return {
    async recordPaymentAndUpdateAccount(payment, accountUpdate) {
      await db.batch([
        db.insert(manualPayments).values(payment),
        db
          .update(ownerAccounts)
          .set({
            manualPaidUntil: accountUpdate.manualPaidUntil,
            extraLocales: accountUpdate.extraLocales,
            updatedAt: accountUpdate.updatedAt,
          })
          .where(eq(ownerAccounts.id, payment.accountId)),
      ]);
      const created = await db.select().from(manualPayments).where(eq(manualPayments.id, payment.id)).get();
      return created!;
    },

    async listByAccount(accountId) {
      return db
        .select()
        .from(manualPayments)
        .where(eq(manualPayments.accountId, accountId))
        .orderBy(desc(manualPayments.createdAt))
        .all();
    },

    async listExpiredManualAccounts(now) {
      return db
        .select()
        .from(ownerAccounts)
        .where(and(isNotNull(ownerAccounts.manualPaidUntil), lte(ownerAccounts.manualPaidUntil, now)))
        .all();
    },

    async clearManualPlan(accountId, updatedAt) {
      await db
        .update(ownerAccounts)
        .set({ manualPaidUntil: null, extraLocales: 0, updatedAt })
        .where(eq(ownerAccounts.id, accountId));
    },
  };
}
