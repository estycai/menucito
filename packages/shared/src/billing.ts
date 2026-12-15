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
  const months = cycleMonths(cycle);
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
}

/** Response of `GET /api/billing`. */
export interface BillingSummary {
  plan: string;
  extraLocales: number;
  /** Whether Mercado Pago credentials are configured (otherwise checkout answers 503). */
  available: boolean;
  /** The current (not cancelled, or cancelled but still paid) subscription, or `null`. */
  subscription: BillingSubscription | null;
  /** Newest first. */
  payments: BillingPayment[];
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
  reason: (planName: string, cycle: BillingCycle) =>
    `Sale Comanda · Plan ${planName} ${cycle === "annual" ? "anual" : "mensual"}`,
} as const;
