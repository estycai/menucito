import { and, desc, eq, inArray, isNotNull, isNull, lte, gt, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  ownerAccounts,
  planChanges,
  subscriptionPayments,
  subscriptions,
  user,
  type PlanChangeRow,
  type SubscriptionPaymentRow,
  type SubscriptionRow,
} from "../db/schema";

const OPEN_STATUSES = ["pending", "authorized", "paused"] as const;

export type NewSubscriptionRow = typeof subscriptions.$inferInsert;
export type PlanChangeChanges = Partial<Pick<PlanChangeRow, "status" | "mpPaymentId">>;
export type SubscriptionChanges = Partial<
  Pick<SubscriptionRow, "status" | "paidUntil" | "cancelRequestedAt" | "lastPaymentRejectedAt" | "expiryNoticeSentAt" | "amountCents" | "plan" | "nextPlan">
>;

/** An account on a paid plan whose plan comes from billing, with its latest paid date. */
export interface BilledAccount {
  accountId: string;
  plan: string;
  paidUntil: Date;
}

/** `subscriptions` and `subscription_payments` of owner accounts (change 21c). Every read is account-scoped. */
export interface BillingRepository {
  /** The pending, authorized or paused subscription of the account (at most one). */
  findOpen(accountId: string): Promise<SubscriptionRow | null>;
  /** The open subscription, or else the newest cancelled one (it may still hold a paid period). */
  findCurrent(accountId: string): Promise<SubscriptionRow | null>;
  findByPreapprovalId(mpPreapprovalId: string): Promise<SubscriptionRow | null>;
  insert(row: NewSubscriptionRow): Promise<SubscriptionRow>;
  update(id: string, changes: SubscriptionChanges, updatedAt: Date): Promise<void>;
  /**
   * Stores a charge by its `mp_payment_id`, updating the status of a known one. Returns the status it had
   * before (`null` when new), so a notification repeated by Mercado Pago is applied only once.
   */
  upsertPayment(row: SubscriptionPaymentRow): Promise<string | null>;
  /** Newest first. */
  listPayments(accountId: string, limit: number): Promise<SubscriptionPaymentRow[]>;
  /** Accounts on a paid plan with at least one paid subscription, and the latest `paid_until` among them. */
  listBilledAccounts(): Promise<BilledAccount[]>;
  /** Cancelled subscriptions whose paid period ends in `(now, until]` and were not warned yet. */
  listExpiringCancelled(now: Date, until: Date): Promise<SubscriptionRow[]>;
  /** Email of the account's owner. */
  ownerEmail(accountId: string): Promise<string | null>;

  // Plan changes (change 26).
  insertChange(row: PlanChangeRow): Promise<void>;
  findChange(id: string): Promise<PlanChangeRow | null>;
  /** The account's upgrade waiting for its payment (at most one is kept pending). */
  findPendingChange(accountId: string): Promise<PlanChangeRow | null>;
  /** Pending changes of every account (daily reconciliation). */
  listPendingChanges(): Promise<PlanChangeRow[]>;
  /** Moves a pending change to `status`. Returns false when it was not pending anymore (someone else applied it). */
  settleChange(id: string, changes: PlanChangeChanges & { status: "approved" | "cancelled" }, updatedAt: Date): Promise<boolean>;
  /** Cancels every pending change of the account. */
  cancelPendingChanges(accountId: string, updatedAt: Date): Promise<void>;
}

export function createBillingRepository(d1: D1Database): BillingRepository {
  const db = drizzle(d1);

  return {
    async findOpen(accountId) {
      const row = await db
        .select()
        .from(subscriptions)
        .where(and(eq(subscriptions.accountId, accountId), inArray(subscriptions.status, [...OPEN_STATUSES])))
        .get();
      return row ?? null;
    },

    async findCurrent(accountId) {
      const open = await this.findOpen(accountId);
      if (open) return open;
      const row = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.accountId, accountId))
        .orderBy(desc(subscriptions.createdAt))
        .get();
      return row ?? null;
    },

    async findByPreapprovalId(mpPreapprovalId) {
      const row = await db.select().from(subscriptions).where(eq(subscriptions.mpPreapprovalId, mpPreapprovalId)).get();
      return row ?? null;
    },

    async insert(row) {
      return db.insert(subscriptions).values(row).returning().get();
    },

    async update(id, changes, updatedAt) {
      await db
        .update(subscriptions)
        .set({ ...changes, updatedAt })
        .where(eq(subscriptions.id, id));
    },

    async upsertPayment(row) {
      const existing = await db
        .select({ status: subscriptionPayments.status })
        .from(subscriptionPayments)
        .where(eq(subscriptionPayments.mpPaymentId, row.mpPaymentId))
        .get();
      if (!existing) {
        await db.insert(subscriptionPayments).values(row).onConflictDoNothing({ target: subscriptionPayments.mpPaymentId });
        return null;
      }
      if (existing.status !== row.status) {
        await db
          .update(subscriptionPayments)
          .set({ status: row.status, amountCents: row.amountCents, paidAt: row.paidAt })
          .where(eq(subscriptionPayments.mpPaymentId, row.mpPaymentId));
      }
      return existing.status;
    },

    async listPayments(accountId, limit) {
      return db
        .select({ payment: subscriptionPayments })
        .from(subscriptionPayments)
        .innerJoin(subscriptions, eq(subscriptions.id, subscriptionPayments.subscriptionId))
        .where(eq(subscriptions.accountId, accountId))
        .orderBy(desc(subscriptionPayments.paidAt))
        .limit(limit)
        .all()
        .then((rows) => rows.map((row) => row.payment));
    },

    async listBilledAccounts() {
      const rows = await db
        .select({
          accountId: subscriptions.accountId,
          plan: ownerAccounts.plan,
          paidUntil: sql<number>`max(${subscriptions.paidUntil})`,
        })
        .from(subscriptions)
        .innerJoin(ownerAccounts, eq(ownerAccounts.id, subscriptions.accountId))
        .where(and(isNotNull(subscriptions.paidUntil), ne(ownerAccounts.plan, "free")))
        .groupBy(subscriptions.accountId, ownerAccounts.plan)
        .all();
      return rows.map((row) => ({ accountId: row.accountId, plan: row.plan, paidUntil: new Date(Number(row.paidUntil)) }));
    },

    async listExpiringCancelled(now, until) {
      return db
        .select()
        .from(subscriptions)
        .where(
          and(
            eq(subscriptions.status, "cancelled"),
            isNotNull(subscriptions.cancelRequestedAt),
            isNull(subscriptions.expiryNoticeSentAt),
            gt(subscriptions.paidUntil, now),
            lte(subscriptions.paidUntil, until),
          ),
        )
        .all();
    },

    async insertChange(row) {
      await db.insert(planChanges).values(row);
    },

    async findChange(id) {
      return (await db.select().from(planChanges).where(eq(planChanges.id, id)).get()) ?? null;
    },

    async findPendingChange(accountId) {
      const row = await db
        .select()
        .from(planChanges)
        .where(and(eq(planChanges.accountId, accountId), eq(planChanges.status, "pending")))
        .orderBy(desc(planChanges.createdAt))
        .get();
      return row ?? null;
    },

    async listPendingChanges() {
      return db.select().from(planChanges).where(eq(planChanges.status, "pending")).all();
    },

    async settleChange(id, changes, updatedAt) {
      const rows = await db
        .update(planChanges)
        .set({ ...changes, updatedAt })
        .where(and(eq(planChanges.id, id), eq(planChanges.status, "pending")))
        .returning({ id: planChanges.id })
        .all();
      return rows.length > 0;
    },

    async cancelPendingChanges(accountId, updatedAt) {
      await db
        .update(planChanges)
        .set({ status: "cancelled", updatedAt })
        .where(and(eq(planChanges.accountId, accountId), eq(planChanges.status, "pending")));
    },

    async ownerEmail(accountId) {
      const row = await db
        .select({ email: user.email })
        .from(ownerAccounts)
        .innerJoin(user, eq(user.id, ownerAccounts.ownerUserId))
        .where(eq(ownerAccounts.id, accountId))
        .get();
      return row?.email ?? null;
    },
  };
}
