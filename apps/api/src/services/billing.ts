import {
  addBillingCycle,
  BILLING_EXPIRY_NOTICE_DAYS,
  BILLING_GRACE_DAYS,
  BILLING_MESSAGES,
  cycleMonths,
  isPaidActive,
  planChargeCents,
  planName,
  type BillingCheckoutInput,
  type BillingCycle,
  type BillingSummary,
  type PaidPlanId,
  type PlanId,
  type SubscriptionStatus,
} from "@menucito/shared";
import type { SubscriptionRow } from "../db/schema";
import { sendEmail } from "../email";
import type { Env } from "../env";
import { createMercadoPagoClient, type MercadoPagoClient } from "../mercadopago";
import { createBillingRepository, type BillingRepository } from "../repositories/billing";
import { createRestaurantsRepository, type RestaurantsRepository } from "../repositories/restaurants";
import { DomainError, RestaurantNotFoundError } from "./errors";
import { restaurantsServiceFor } from "./restaurants";

const DAY_MS = 24 * 60 * 60 * 1000;
const PAYMENTS_SHOWN = 24;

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

/** Billing emails, sent to the account owner. */
export type BillingEmailKind = "payment_rejected" | "plan_expiring" | "plan_expired";

export interface BillingDeps {
  billing: BillingRepository;
  restaurants: Pick<RestaurantsRepository, "findAccountById">;
  /** `null` when MP_ACCESS_TOKEN is missing: checkout answers 503, notifications are ignored. */
  mp: MercadoPagoClient | null;
  /** Applies a plan to an account with the downgrade/upgrade rules (`RestaurantsService.setAccountPlan`). */
  setAccountPlan(accountId: string, plan: PlanId): Promise<void>;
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
      await billing.update(sub.id, { paidUntil, lastPaymentRejectedAt: null }, now());
      await deps.setAccountPlan(sub.accountId, sub.plan as PlanId);
    } else if (payment.status === "rejected") {
      await billing.update(sub.id, { lastPaymentRejectedAt: now() }, now());
      await notifyOwner(sub.accountId, "payment_rejected", sub);
    }
  }

  return {
    async summary(accountId: string): Promise<BillingSummary> {
      const account = await deps.restaurants.findAccountById(accountId);
      if (!account) throw new RestaurantNotFoundError();
      const [current, payments] = await Promise.all([billing.findCurrent(accountId), billing.listPayments(accountId, PAYMENTS_SHOWN)]);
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
            }
          : null,
        payments: payments.map((payment) => ({
          id: payment.id,
          amountCents: payment.amountCents,
          status: payment.status,
          paidAt: payment.paidAt.toISOString(),
        })),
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
      await billing.update(open.id, { status: "cancelled", cancelRequestedAt: open.status === "pending" ? null : now() }, now());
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

      let warned = 0;
      for (const sub of await billing.listExpiringCancelled(at, new Date(at.getTime() + BILLING_EXPIRY_NOTICE_DAYS * DAY_MS))) {
        await notifyOwner(sub.accountId, "plan_expiring", sub);
        await billing.update(sub.id, { expiryNoticeSentAt: at }, at);
        warned++;
      }
      return { expired, warned };
    },
  };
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
    restaurants: restaurantsRepo,
    mp,
    setAccountPlan: (accountId, plan) => restaurantsServiceFor(env.DB).setAccountPlan(accountId, plan),
    sendEmail: (to, kind, details) => {
      const copy = EMAIL_COPY[kind];
      return sendEmail(env, { to, subject: copy.subject, intro: copy.intro(details.planName, dateAr(details.paidUntil)), cta: copy.cta, link: planUrl });
    },
    backUrl: env.MP_BACK_URL || planUrl,
    payerEmailOverride: env.MP_TEST_PAYER_EMAIL,
  });
}
