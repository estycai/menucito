import {
  addBillingCycle,
  billingDaysLeft,
  billingPeriodStart,
  BILLING_EXPIRY_NOTICE_DAYS,
  BILLING_GRACE_DAYS,
  BILLING_MESSAGES,
  cycleMonths,
  formatDayMonthAr,
  isPaidActive,
  planChargeCents,
  planName,
  prorateUpgradeCents,
  SUPERADMIN_MESSAGES,
  type BillingChangeQuote,
  type BillingChangeResult,
  type BillingCheckoutInput,
  type BillingCycle,
  type BillingSummary,
  type PaidPlanId,
  type PlanId,
  type SubscriptionStatus,
} from "@menucito/shared";
import type { PlanChangeRow, SubscriptionRow } from "../db/schema";
import { sendEmail } from "../email";
import type { Env } from "../env";
import { createMercadoPagoClient, type MercadoPagoClient } from "../mercadopago";
import { createBillingRepository, type BillingRepository } from "../repositories/billing";
import { createManualPaymentsRepository, type ManualPaymentsRepository } from "../repositories/manual-payments";
import { createRestaurantsRepository, type RestaurantsRepository } from "../repositories/restaurants";
import { DomainError, ManualPlanActiveError, RestaurantNotFoundError } from "./errors";
import { restaurantsServiceFor } from "./restaurants";

const DAY_MS = 24 * 60 * 60 * 1000;
const PAYMENTS_SHOWN = 24;
/** A difference payment not made in this time is dropped by the daily job (change 26). */
const PENDING_CHANGE_TTL_MS = 2 * DAY_MS;

/** Mercado Pago credentials are not configured (503). */
export class BillingUnavailableError extends DomainError {
  readonly code = "BILLING_UNAVAILABLE";
  constructor() {
    super(BILLING_MESSAGES.unavailable);
  }
}

/** The account already has an authorized (or paused) subscription (409). */
export class SubscriptionActiveError extends DomainError {
  readonly code = "SUBSCRIPTION_ACTIVE";
  constructor() {
    super(BILLING_MESSAGES.subscriptionActive);
  }
}

/** There is no open subscription to cancel (404). */
export class NoSubscriptionError extends DomainError {
  readonly code = "NO_SUBSCRIPTION";
  constructor() {
    super(BILLING_MESSAGES.noSubscription);
  }
}

/** The plan cannot be changed: no authorized, paid subscription, or its renewal was cancelled (409). */
export class PlanChangeNotAllowedError extends DomainError {
  readonly code = "PLAN_CHANGE_NOT_ALLOWED";
  constructor(message: string = BILLING_MESSAGES.changeNotAllowed) {
    super(message);
  }
}

/** Billing emails, sent to the account owner. */
export type BillingEmailKind = "payment_rejected" | "plan_expiring" | "plan_expired";

export interface BillingDeps {
  billing: BillingRepository;
  manualPayments?: Pick<ManualPaymentsRepository, "listExpiredManualAccounts" | "clearManualPlan">;
  restaurants: Pick<RestaurantsRepository, "findAccountById">;
  /** `null` when MP_ACCESS_TOKEN is missing: checkout answers 503, notifications are ignored. */
  mp: MercadoPagoClient | null;
  /** Applies a plan to an account with the downgrade/upgrade rules (`RestaurantsService.setAccountPlan`). */
  setAccountPlan(accountId: string, plan: PlanId, options?: { force?: boolean }): Promise<void>;
  sendEmail(to: string, kind: BillingEmailKind, details: { planName: string; paidUntil: Date | null }): Promise<void>;
  /** Where Mercado Pago sends the owner back after the checkout (the admin plan page). */
  backUrl: string;
  /** Dev-only override of the payer email: Mercado Pago test buyers have their own emails. */
  payerEmailOverride?: string;
  now?: () => Date;
  generateId?: () => string;
}

const isOpen = (status: string) => status === "pending" || status === "authorized" || status === "paused";

function toStatus(value: string): SubscriptionStatus {
  return value === "authorized" || value === "paused" || value === "cancelled" ? value : "pending";
}

/**
 * Plan billing with Mercado Pago subscriptions (change 21c). The plan of an account changes only here
 * (or through the testing switch): an approved charge upgrades it and extends `paid_until`; a rejected one
 * keeps the plan during `BILLING_GRACE_DAYS` while Mercado Pago retries; `runDaily` downgrades expired
 * accounts to free. Gifted accounts (a plan set by hand, no paid subscription) never expire.
 */
export function createBillingService(deps: BillingDeps) {
  const now = deps.now ?? (() => new Date());
  const generateId = deps.generateId ?? (() => crypto.randomUUID());
  const { billing } = deps;

  async function notifyOwner(accountId: string, kind: BillingEmailKind, sub: SubscriptionRow) {
    const email = await billing.ownerEmail(accountId);
    if (email) await deps.sendEmail(email, kind, { planName: planName(sub.plan), paidUntil: sub.paidUntil });
  }

  async function applyPayment(sub: SubscriptionRow, payment: { id: string; status: string | null; amountCents: number; date: Date }) {
    if (!payment.status) return;
    const previous = await billing.upsertPayment({
      id: generateId(),
      subscriptionId: sub.id,
      mpPaymentId: payment.id,
      amountCents: payment.amountCents,
      status: payment.status,
      paidAt: payment.date,
      createdAt: now(),
    });
    if (previous === payment.status) return;

    if (payment.status === "approved") {
      const base = sub.paidUntil && sub.paidUntil.getTime() > payment.date.getTime() ? sub.paidUntil : payment.date;
      const paidUntil = addBillingCycle(base, sub.cycle as BillingCycle);
      // A scheduled downgrade (change 26) starts with the first charge at the new price.
      const plan = sub.nextPlan ?? sub.plan;
      await billing.update(sub.id, { paidUntil, lastPaymentRejectedAt: null, plan, nextPlan: null }, now());
      await deps.setAccountPlan(sub.accountId, plan as PlanId);
    } else if (payment.status === "rejected") {
      await billing.update(sub.id, { lastPaymentRejectedAt: now() }, now());
      await notifyOwner(sub.accountId, "payment_rejected", sub);
    }
  }

  /** Rejects Mercado Pago flows while an active manual plan covers this account (spec 27). */
  async function assertNoActiveManualPlan(accountId: string): Promise<void> {
    const account = await deps.restaurants.findAccountById(accountId);
    if (!account) throw new RestaurantNotFoundError();
    if (account.manualPaidUntil && account.manualPaidUntil.getTime() > now().getTime()) {
      throw new ManualPlanActiveError(SUPERADMIN_MESSAGES.manualPlanActive(formatDayMonthAr(account.manualPaidUntil)));
    }
  }

  /** The authorized, paid, not-cancelled subscription a plan change applies to, or a 409. */
  async function changeableSubscription(accountId: string): Promise<SubscriptionRow & { paidUntil: Date }> {
    await assertNoActiveManualPlan(accountId);
    const open = await billing.findOpen(accountId);
    if (!open || open.status !== "authorized" || !open.paidUntil || open.paidUntil.getTime() <= now().getTime()) {
      throw new PlanChangeNotAllowedError();
    }
    return open as SubscriptionRow & { paidUntil: Date };
  }

  async function chargeFor(accountId: string, plan: PaidPlanId, cycle: BillingCycle): Promise<number> {
    const account = await deps.restaurants.findAccountById(accountId);
    if (!account) throw new RestaurantNotFoundError();
    return planChargeCents(plan, cycle, plan === "pro" ? account.extraLocales : 0);
  }

  async function quote(accountId: string, plan: PaidPlanId): Promise<{ quote: BillingChangeQuote; sub: SubscriptionRow & { paidUntil: Date } }> {
    const sub = await changeableSubscription(accountId);
    const cycle = sub.cycle as BillingCycle;
    const current = (sub.nextPlan ?? sub.plan) as PaidPlanId;
    if (plan === current) throw new PlanChangeNotAllowedError(BILLING_MESSAGES.samePlan);
    const nextChargeCents = await chargeFor(accountId, plan, cycle);
    // Choosing the subscribed plan again while a downgrade is scheduled counts as a downgrade: it undoes it.
    const upgrade = planChargeCents(plan, cycle) > planChargeCents(sub.plan as PaidPlanId, cycle);
    const at = now();
    const payNowCents = upgrade
      ? prorateUpgradeCents({
          currentAmountCents: sub.amountCents,
          newAmountCents: nextChargeCents,
          periodStart: billingPeriodStart(sub.paidUntil, cycle),
          periodEnd: sub.paidUntil,
          now: at,
        })
      : 0;
    return {
      sub,
      quote: {
        plan,
        fromPlan: sub.plan as PaidPlanId,
        kind: upgrade ? "upgrade" : "downgrade",
        cycle,
        payNowCents,
        daysLeft: billingDaysLeft(sub.paidUntil, at),
        nextChargeCents,
        nextChargeDate: sub.paidUntil.toISOString(),
      },
    };
  }

  /** Moves the subscription and the account to `plan` now and re-prices the next charges. Idempotent per change. */
  async function applyUpgrade(change: PlanChangeRow, mpPaymentId: string | null): Promise<void> {
    if (!deps.mp) return;
    const sub = await billing.findOpen(change.accountId);
    if (!sub || sub.id !== change.subscriptionId) {
      await billing.settleChange(change.id, { status: "cancelled" }, now());
      return;
    }
    const plan = change.toPlan as PaidPlanId;
    const amountCents = await chargeFor(change.accountId, plan, sub.cycle as BillingCycle);
    // Mercado Pago first: if it fails the change stays pending and the next confirmation retries.
    if (amountCents !== sub.amountCents) await deps.mp.updatePreapprovalAmount(sub.mpPreapprovalId, amountCents);
    if (!(await billing.settleChange(change.id, { status: "approved", mpPaymentId }, now()))) return;
    await billing.update(sub.id, { plan, amountCents, nextPlan: null }, now());
    await deps.setAccountPlan(change.accountId, plan);
  }

  /** Looks up the payments of a pending change and applies it when one was approved. */
  async function reconcileChange(change: PlanChangeRow): Promise<boolean> {
    if (!deps.mp || change.status !== "pending") return false;
    const approved = (await deps.mp.searchPayments(change.id)).find((payment) => payment.status === "approved");
    if (!approved) return false;
    await applyUpgrade(change, approved.id);
    return true;
  }

  const service = {
    async summary(accountId: string): Promise<BillingSummary> {
      const account = await deps.restaurants.findAccountById(accountId);
      if (!account) throw new RestaurantNotFoundError();
      const [current, payments, pending] = await Promise.all([
        billing.findCurrent(accountId),
        billing.listPayments(accountId, PAYMENTS_SHOWN),
        billing.findPendingChange(accountId),
      ]);
      const at = now();
      // A cancelled subscription is still shown while its paid period lasts.
      const shown = current && (isOpen(current.status) || isPaidActive(current, at, 0)) ? current : null;
      return {
        plan: account.plan,
        extraLocales: account.extraLocales,
        available: deps.mp !== null,
        subscription: shown
          ? {
              plan: shown.plan as PaidPlanId,
              cycle: shown.cycle as BillingCycle,
              status: toStatus(shown.status),
              amountCents: shown.amountCents,
              paidUntil: shown.paidUntil?.toISOString() ?? null,
              cancelRequested: shown.cancelRequestedAt !== null,
              lastPaymentRejected: shown.lastPaymentRejectedAt !== null,
              nextPlan: shown.nextPlan ? (shown.nextPlan as PaidPlanId) : null,
            }
          : null,
        pendingChange:
          pending?.initPoint && shown && isOpen(shown.status)
            ? { plan: pending.toPlan as PaidPlanId, amountCents: pending.amountCents, initPoint: pending.initPoint }
            : null,
        payments: payments.map((payment) => ({
          id: payment.id,
          amountCents: payment.amountCents,
          status: payment.status,
          paidAt: payment.paidAt.toISOString(),
        })),
        manualPaidUntil:
          account.manualPaidUntil && account.manualPaidUntil.getTime() > at.getTime()
            ? account.manualPaidUntil.toISOString()
            : null,
      };
    },

    /**
     * Creates a Mercado Pago preapproval for `plan`/`cycle` and returns its checkout URL. A previous
     * pending one (abandoned checkout) is cancelled first. An authorized or paused one answers 409.
     */
    async checkout(accountId: string, input: BillingCheckoutInput): Promise<{ initPoint: string }> {
      if (!deps.mp) throw new BillingUnavailableError();
      const [account, ownerEmail] = await Promise.all([deps.restaurants.findAccountById(accountId), billing.ownerEmail(accountId)]);
      if (!account || !ownerEmail) throw new RestaurantNotFoundError();
      if (account.manualPaidUntil && account.manualPaidUntil.getTime() > now().getTime()) {
        throw new ManualPlanActiveError(SUPERADMIN_MESSAGES.manualPlanActive(formatDayMonthAr(account.manualPaidUntil)));
      }

      const open = await billing.findOpen(accountId);
      if (open && open.status !== "pending") throw new SubscriptionActiveError();
      if (open) {
        await deps.mp.cancelPreapproval(open.mpPreapprovalId).catch(() => undefined);
        await billing.update(open.id, { status: "cancelled" }, now());
      }

      const extraLocales = input.plan === "pro" ? account.extraLocales : 0;
      const amountCents = planChargeCents(input.plan, input.cycle, extraLocales);
      const preapproval = await deps.mp.createPreapproval({
        reason: BILLING_MESSAGES.reason(planName(input.plan), input.cycle),
        externalReference: accountId,
        payerEmail: deps.payerEmailOverride || ownerEmail,
        frequencyMonths: cycleMonths(input.cycle),
        amountCents,
        backUrl: deps.backUrl,
      });
      if (!preapproval.initPoint) throw new BillingUnavailableError();

      const at = now();
      await billing.insert({
        id: generateId(),
        accountId,
        mpPreapprovalId: preapproval.id,
        plan: input.plan,
        cycle: input.cycle,
        amountCents,
        status: "pending",
        createdAt: at,
        updatedAt: at,
      });
      return { initPoint: preapproval.initPoint };
    },

    /**
     * Cancels the renewal. The plan holds until `paid_until` (the daily job downgrades it after);
     * a pending subscription is simply dropped.
     */
    async cancel(accountId: string): Promise<void> {
      if (!deps.mp) throw new BillingUnavailableError();
      const open = await billing.findOpen(accountId);
      if (!open) throw new NoSubscriptionError();
      await deps.mp.cancelPreapproval(open.mpPreapprovalId);
      await billing.update(
        open.id,
        { status: "cancelled", cancelRequestedAt: open.status === "pending" ? null : now(), nextPlan: null },
        now(),
      );
      await billing.cancelPendingChanges(accountId, now());
    },

    /** What moving the active subscription to `plan` costs and when (change 26). */
    async quoteChange(accountId: string, plan: PaidPlanId): Promise<BillingChangeQuote> {
      if (!deps.mp) throw new BillingUnavailableError();
      return (await quote(accountId, plan)).quote;
    },

    /**
     * Upgrade: a one-time payment of the prorated difference (or nothing under the minimum, applied at
     * once). Downgrade: the next charges are re-priced and the plan changes with the next charge.
     */
    async changePlan(accountId: string, plan: PaidPlanId): Promise<BillingChangeResult> {
      if (!deps.mp) throw new BillingUnavailableError();
      const { quote: q, sub } = await quote(accountId, plan);
      await billing.cancelPendingChanges(accountId, now());

      if (q.kind === "downgrade") {
        if (q.nextChargeCents !== sub.amountCents) await deps.mp.updatePreapprovalAmount(sub.mpPreapprovalId, q.nextChargeCents);
        // Back to the plan it had: just drop the scheduled change.
        await billing.update(sub.id, { amountCents: q.nextChargeCents, nextPlan: plan === sub.plan ? null : plan }, now());
        return { kind: "scheduled" };
      }

      const at = now();
      const change: PlanChangeRow = {
        id: generateId(),
        accountId,
        subscriptionId: sub.id,
        toPlan: plan,
        amountCents: q.payNowCents,
        mpPreferenceId: null,
        initPoint: null,
        mpPaymentId: null,
        status: "pending",
        createdAt: at,
        updatedAt: at,
      };
      if (q.payNowCents === 0) {
        await billing.insertChange(change);
        await applyUpgrade(change, null);
        return { kind: "applied" };
      }

      const ownerEmail = await billing.ownerEmail(accountId);
      if (!ownerEmail) throw new RestaurantNotFoundError();
      const backUrl = new URL(deps.backUrl);
      backUrl.searchParams.set("cambio", "1");
      const preference = await deps.mp.createPreference({
        title: BILLING_MESSAGES.changeReason(planName(plan)),
        amountCents: q.payNowCents,
        externalReference: change.id,
        payerEmail: deps.payerEmailOverride || ownerEmail,
        backUrl: backUrl.toString(),
      });
      if (!preference.initPoint) throw new BillingUnavailableError();
      await billing.insertChange({ ...change, mpPreferenceId: preference.id, initPoint: preference.initPoint });
      return { kind: "payment", initPoint: preference.initPoint };
    },

    /** Checks Mercado Pago for the payment of the pending upgrade (back from the checkout, or "Ya pagué"). */
    async confirmChange(accountId: string): Promise<BillingSummary> {
      const pending = await billing.findPendingChange(accountId);
      if (pending) await reconcileChange(pending);
      return service.summary(accountId);
    },

    /** Drops the pending upgrade payment. */
    async cancelChange(accountId: string): Promise<BillingSummary> {
      await billing.cancelPendingChanges(accountId, now());
      return service.summary(accountId);
    },

    /** Undoes a scheduled downgrade: the next charges go back to the current plan's price. */
    async keepPlan(accountId: string): Promise<BillingSummary> {
      if (!deps.mp) throw new BillingUnavailableError();
      const sub = await changeableSubscription(accountId);
      if (sub.nextPlan) {
        const amountCents = await chargeFor(accountId, sub.plan as PaidPlanId, sub.cycle as BillingCycle);
        if (amountCents !== sub.amountCents) await deps.mp.updatePreapprovalAmount(sub.mpPreapprovalId, amountCents);
        await billing.update(sub.id, { amountCents, nextPlan: null }, now());
      }
      return service.summary(accountId);
    },

    /** Whether a Pro owner may contract an extra locale (it is added to the next charges). */
    async canAddExtraLocale(accountId: string): Promise<boolean> {
      const open = await billing.findOpen(accountId);
      return open?.status === "authorized" && open.plan === "pro";
    },

    /** Re-prices the open Pro subscription after the account's extra locales changed. */
    async syncExtraLocales(accountId: string): Promise<void> {
      const open = await billing.findOpen(accountId);
      if (!deps.mp || !open || open.plan !== "pro") return;
      const account = await deps.restaurants.findAccountById(accountId);
      if (!account) return;
      const amountCents = planChargeCents("pro", open.cycle as BillingCycle, account.extraLocales);
      if (amountCents === open.amountCents) return;
      await deps.mp.updatePreapprovalAmount(open.mpPreapprovalId, amountCents);
      await billing.update(open.id, { amountCents }, now());
    },

    /**
     * Applies a Mercado Pago notification. The payload is never trusted: the resource is fetched from
     * the API by id, and unknown preapprovals are ignored. Safe to repeat.
     */
    async handleNotification(type: string, dataId: string): Promise<void> {
      if (!deps.mp) return;
      if (type === "subscription_preapproval") {
        const preapproval = await deps.mp.getPreapproval(dataId);
        const sub = await billing.findByPreapprovalId(preapproval.id);
        if (!sub || sub.status === "cancelled") return;
        const status = toStatus(preapproval.status);
        if (status === sub.status) return;
        // Cancelled from Mercado Pago (by the payer): like a cancellation from the admin.
        await billing.update(sub.id, { status, ...(status === "cancelled" ? { cancelRequestedAt: now() } : {}) }, now());
        return;
      }
      if (type === "payment") {
        const payment = await deps.mp.getPayment(dataId);
        const change = payment.externalReference ? await billing.findChange(payment.externalReference) : null;
        if (change && change.status === "pending" && payment.status === "approved") await applyUpgrade(change, payment.id);
        return;
      }
      if (type === "subscription_authorized_payment") {
        const payment = await deps.mp.getAuthorizedPayment(dataId);
        const sub = await billing.findByPreapprovalId(payment.preapprovalId);
        if (!sub) return;
        await applyPayment(sub, { id: payment.id, status: payment.paymentStatus, amountCents: payment.amountCents, date: payment.date });
      }
    },

    /**
     * Daily job (cron): drops to free the accounts whose paid period ended (plus the grace days while
     * Mercado Pago retries an authorized one), cancelling a subscription that exhausted its retries, and
     * warns owners whose cancelled subscription ends in `BILLING_EXPIRY_NOTICE_DAYS`.
     */
    async runDaily(): Promise<{ expired: number; warned: number }> {
      const at = now();
      for (const change of await billing.listPendingChanges()) {
        const applied = await reconcileChange(change).catch(() => false);
        if (!applied && at.getTime() - change.createdAt.getTime() > PENDING_CHANGE_TTL_MS) {
          await billing.settleChange(change.id, { status: "cancelled" }, at);
        }
      }
      let expired = 0;
      for (const account of await billing.listBilledAccounts()) {
        const current = await billing.findCurrent(account.accountId);
        if (!current) continue;
        const grace = current.status === "cancelled" ? 0 : BILLING_GRACE_DAYS;
        if (isPaidActive({ paidUntil: account.paidUntil }, at, grace)) continue;
        if (isOpen(current.status)) {
          if (deps.mp) await deps.mp.cancelPreapproval(current.mpPreapprovalId).catch(() => undefined);
          await billing.update(current.id, { status: "cancelled" }, at);
        }
        await deps.setAccountPlan(account.accountId, "free");
        await notifyOwner(account.accountId, "plan_expired", current);
        expired++;
      }

      if (deps.manualPayments) {
        for (const manualAccount of await deps.manualPayments.listExpiredManualAccounts(at)) {
          const prevPlan = manualAccount.plan;
          const prevPaidUntil = manualAccount.manualPaidUntil;
          await deps.manualPayments.clearManualPlan(manualAccount.id, at);
          await deps.setAccountPlan(manualAccount.id, "free", { force: true });
          const email = await billing.ownerEmail(manualAccount.id);
          if (email) {
            await deps.sendEmail(email, "plan_expired", { planName: planName(prevPlan), paidUntil: prevPaidUntil });
          }
          expired++;
        }
      }

      let warned = 0;
      for (const sub of await billing.listExpiringCancelled(at, new Date(at.getTime() + BILLING_EXPIRY_NOTICE_DAYS * DAY_MS))) {
        await notifyOwner(sub.accountId, "plan_expiring", sub);
        await billing.update(sub.id, { expiryNoticeSentAt: at }, at);
        warned++;
      }
      return { expired, warned };
    },
  };
  return service;
}

export type BillingService = ReturnType<typeof createBillingService>;

const EMAIL_COPY: Record<BillingEmailKind, { subject: string; intro: (planName: string, until: string) => string; cta: string }> = {
  payment_rejected: {
    subject: "No pudimos cobrar tu plan",
    intro: (plan) =>
      `Mercado Pago rechazó el cobro de tu plan ${plan}. Lo va a reintentar en los próximos días; si querés, actualizá tu medio de pago para no perder las funciones del plan.`,
    cta: "Ver mi plan",
  },
  plan_expiring: {
    subject: "Tu plan está por vencer",
    intro: (plan, until) => `Cancelaste la renovación de tu plan ${plan}. Lo vas a poder usar hasta el ${until}; después tu cuenta pasa al plan Gratis.`,
    cta: "Renovar mi plan",
  },
  plan_expired: {
    subject: "Tu plan venció",
    intro: (plan) => `Tu plan ${plan} venció y tu cuenta pasó al plan Gratis. No se borró nada: volvé a suscribirte cuando quieras para recuperar todo.`,
    cta: "Volver a suscribirme",
  },
};

const dateAr = (date: Date | null) =>
  date ? new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "numeric", month: "long" }).format(date) : "";

/** Wires the service with D1, the Mercado Pago client (or `Env.MP_CLIENT` in tests) and Resend. */
export function billingServiceFor(env: Env): BillingService {
  const restaurantsRepo = createRestaurantsRepository(env.DB);
  const mp = env.MP_CLIENT ?? (env.MP_ACCESS_TOKEN ? createMercadoPagoClient(env.MP_ACCESS_TOKEN) : null);
  const planUrl = `${env.BETTER_AUTH_URL.replace(/\/$/, "")}/plan`;
  return createBillingService({
    billing: createBillingRepository(env.DB),
    manualPayments: createManualPaymentsRepository(env.DB),
    restaurants: restaurantsRepo,
    mp,
    setAccountPlan: (accountId, plan, options) => restaurantsServiceFor(env.DB).setAccountPlan(accountId, plan, options),
    sendEmail: (to, kind, details) => {
      const copy = EMAIL_COPY[kind];
      return sendEmail(env, { to, subject: copy.subject, intro: copy.intro(details.planName, dateAr(details.paidUntil)), cta: copy.cta, link: planUrl });
    },
    backUrl: env.MP_BACK_URL || planUrl,
    payerEmailOverride: env.MP_TEST_PAYER_EMAIL,
  });
}
