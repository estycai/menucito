import { z } from "zod";
import type { BillingCycle, PlanId } from "./plans";

/** Days a paid plan keeps working after `paidUntil` while Mercado Pago retries a rejected charge (21c). */
export const BILLING_GRACE_DAYS = 5;

/** Days before the end of a cancelled subscription when the owner gets the "Pro por vencer" email. */
export const BILLING_EXPIRY_NOTICE_DAYS = 3;

/** Plans that are charged (the free plan never goes through Mercado Pago). */
export const PAID_PLAN_IDS = ["basic", "pro"] as const satisfies readonly PlanId[];
export type PaidPlanId = (typeof PAID_PLAN_IDS)[number];

export const BILLING_CYCLES = ["monthly", "annual"] as const satisfies readonly BillingCycle[];

/** Body of `POST /api/billing/checkout`. */
export const billingCheckoutSchema = z.object({
  plan: z.enum(PAID_PLAN_IDS),
  cycle: z.enum(BILLING_CYCLES),
});
export type BillingCheckoutInput = z.infer<typeof billingCheckoutSchema>;

/** Mercado Pago preapproval states, as the API stores them. */
export const SUBSCRIPTION_STATUSES = ["pending", "authorized", "paused", "cancelled"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** Months a billing cycle covers. */
export function cycleMonths(cycle: BillingCycle): number {
  return cycle === "annual" ? 12 : 1;
}

/**
 * `from` moved one billing cycle forward, in calendar months (UTC). The day of the month is clamped, so
 * 31 Jan + 1 month is 28/29 Feb, never 2/3 Mar.
 */
export function addBillingCycle(from: Date, cycle: BillingCycle): Date {
  return addMonthsClamped(from, cycleMonths(cycle));
}

/** Start of the paid period that ends at `paidUntil` (one cycle back, same clamping as `addBillingCycle`). */
export function billingPeriodStart(paidUntil: Date, cycle: BillingCycle): Date {
  return addMonthsClamped(paidUntil, -cycleMonths(cycle));
}

function addMonthsClamped(from: Date, months: number): Date {
  const target = new Date(from.getTime());
  const day = target.getUTCDate();
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target;
}

/** Whether a paid period still holds at `now`: before `paidUntil` plus the grace days. */
export function isPaidActive(sub: { paidUntil: Date | null }, now: Date, graceDays = BILLING_GRACE_DAYS): boolean {
  if (!sub.paidUntil) return false;
  return now.getTime() < sub.paidUntil.getTime() + graceDays * 24 * 60 * 60 * 1000;
}

/** Below this difference an upgrade is not charged: it applies at once (change 26). */
export const PLAN_CHANGE_MIN_CHARGE_CENTS = 10_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days left from `now` to `periodEnd` (a started day counts), never negative. */
export function billingDaysLeft(periodEnd: Date, now: Date): number {
  return Math.max(0, Math.ceil((periodEnd.getTime() - now.getTime()) / DAY_MS));
}

/**
 * What an upgrade costs today: the price difference of one charge times the share of the paid period
 * that is left, rounded to whole pesos. Zero when the plan is not more expensive or the result is under
 * `PLAN_CHANGE_MIN_CHARGE_CENTS`.
 */
export function prorateUpgradeCents(input: {
  currentAmountCents: number;
  newAmountCents: number;
  periodStart: Date;
  periodEnd: Date;
  now: Date;
}): number {
  const delta = input.newAmountCents - input.currentAmountCents;
  const total = input.periodEnd.getTime() - input.periodStart.getTime();
  const left = Math.min(Math.max(input.periodEnd.getTime() - input.now.getTime(), 0), total);
  if (delta <= 0 || total <= 0 || left <= 0) return 0;
  const cents = Math.round((delta * left) / total / 100) * 100;
  return cents < PLAN_CHANGE_MIN_CHARGE_CENTS ? 0 : cents;
}

/** Body of `POST /api/billing/change` and query of `GET /api/billing/change`. */
export const planChangeSchema = z.object({ plan: z.enum(PAID_PLAN_IDS) });
export type PlanChangeInput = z.infer<typeof planChangeSchema>;

/** Response of `GET /api/billing/change`: what changing to `plan` means, in numbers. */
export interface BillingChangeQuote {
  plan: PaidPlanId;
  fromPlan: PaidPlanId;
  kind: "upgrade" | "downgrade";
  cycle: BillingCycle;
  /** What is paid today (0: nothing to pay, an upgrade applies at once). */
  payNowCents: number;
  /** Days left until the next charge. */
  daysLeft: number;
  /** Amount of every charge from the next one on. */
  nextChargeCents: number;
  /** ISO date of the next charge (end of the paid period). */
  nextChargeDate: string;
}

/** Response of `POST /api/billing/change`. */
export type BillingChangeResult =
  | { kind: "payment"; initPoint: string }
  | { kind: "applied" }
  | { kind: "scheduled" };

/** A difference payment started and not paid yet. */
export interface BillingPendingChange {
  plan: PaidPlanId;
  amountCents: number;
  initPoint: string;
}

export interface BillingPayment {
  id: string;
  amountCents: number;
  /** Mercado Pago status of the charge (`approved`, `rejected`, ...). */
  status: string;
  /** ISO date of the charge. */
  paidAt: string;
}

export interface BillingSubscription {
  plan: PaidPlanId;
  cycle: BillingCycle;
  status: SubscriptionStatus;
  amountCents: number;
  /** ISO date until which the plan is paid, or `null` before the first approved charge. */
  paidUntil: string | null;
  /** The owner cancelled the renewal: the plan holds until `paidUntil`. */
  cancelRequested: boolean;
  /** The last charge was rejected: Mercado Pago is retrying and the owner should update the payment method. */
  lastPaymentRejected: boolean;
  /** Scheduled downgrade: the next charge moves the account to this plan (change 26). */
  nextPlan: PaidPlanId | null;
}

/** Response of `GET /api/billing`. */
export interface BillingSummary {
  plan: string;
  extraLocales: number;
  /** Whether Mercado Pago credentials are configured (otherwise checkout answers 503). */
  available: boolean;
  /** The current (not cancelled, or cancelled but still paid) subscription, or `null`. */
  subscription: BillingSubscription | null;
  /** Upgrade waiting for its difference payment (change 26). */
  pendingChange: BillingPendingChange | null;
  /** Newest first. */
  payments: BillingPayment[];
  /** ISO date when an active manual plan expires, or `null` (spec 27). */
  manualPaidUntil?: string | null;
}

/** Response of `POST /api/billing/checkout`. */
export interface BillingCheckoutResponse {
  /** Mercado Pago checkout URL to redirect the owner to. */
  initPoint: string;
}

export const BILLING_MESSAGES = {
  unavailable: "El cobro no está disponible por ahora",
  subscriptionActive: "Ya tenés una suscripción activa. Cancelala para cambiar de plan o de ciclo.",
  noSubscription: "No tenés una suscripción activa",
  changeNotAllowed: "Para cambiar de plan necesitás una suscripción activa y al día",
  changeCycle: "Para cambiar entre mensual y anual, cancelá la renovación y volvé a suscribirte",
  samePlan: "Ya estás en ese plan",
  changeReason: (planName: string) => `Sale Comanda · Diferencia para pasar a ${planName}`,
  reason: (planName: string, cycle: BillingCycle) =>
    `Sale Comanda · Plan ${planName} ${cycle === "annual" ? "anual" : "mensual"}`,
} as const;
