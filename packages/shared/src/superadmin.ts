import { z } from "zod";
import { addBillingCycle, billingDaysLeft, PAID_PLAN_IDS, type PaidPlanId } from "./billing";
import { ALL_PERMISSIONS, type PermissionKey } from "./permissions";
import { isCalendarDateKey, localDateKey, localDayRange } from "./time";

/** Lifetime of a support session (2 hours, non-renewable). */
export const SUPPORT_SESSION_TTL_MS = 2 * 60 * 60 * 1000;

/** Lifetime of the single-use cross-domain handoff token (60 seconds). */
export const SUPPORT_GRANT_TTL_MS = 60 * 1000;

/** Days before manual plan expiry when the owner sees the "!" badge + tooltip. */
export const MANUAL_EXPIRY_BADGE_DAYS = 7;

/** Days before manual plan expiry when the owner also sees the daily popup. */
export const MANUAL_EXPIRY_POPUP_DAYS = 3;

/**
 * Permission keys excluded for the support member: write/export actions on orders, customers, cash
 * and reports. `orders.settings` stays granted because support can configure order messages.
 */
const SUPPORT_EXCLUDED_PERMISSIONS: ReadonlySet<PermissionKey> = new Set<PermissionKey>([
  "orders.status",
  "orders.payment",
  "orders.export",
  "orders.assign",
  "orders.create",
  "orders.edit",
  "customers.edit",
  "customers.delete",
  "customers.export",
  "coupons.edit",
  "coupons.offer",
  "cash.open",
  "cash.movements",
  "cash.close",
  "cash.settle",
  "stats.export",
]);

/** Effective permission keys granted to a support member. */
export const SUPPORT_PERMISSIONS: readonly PermissionKey[] = ALL_PERMISSIONS.filter(
  (key) => !SUPPORT_EXCLUDED_PERMISSIONS.has(key),
);

export const MANUAL_PAYMENT_METHODS = ["cash", "transfer"] as const;
export type ManualPaymentMethod = (typeof MANUAL_PAYMENT_METHODS)[number];

export const MANUAL_PAYMENT_METHOD_LABELS: Readonly<Record<ManualPaymentMethod, string>> = {
  cash: "Efectivo",
  transfer: "Transferencia",
};

export const SUPERADMIN_ACCOUNT_FILTERS = ["free", "basic", "pro", "manual", "expiring"] as const;
export type SuperadminAccountFilter = (typeof SUPERADMIN_ACCOUNT_FILTERS)[number];

export const AUDIT_ORIGINS = ["panel", "support"] as const;
export type AuditOrigin = (typeof AUDIT_ORIGINS)[number];

export const AUDIT_RESULTS = ["ok", "error"] as const;
export type AuditResult = (typeof AUDIT_RESULTS)[number];

export const MANUAL_PAYMENT_NOTE_MAX_LENGTH = 300;
export const EXTRA_LOCALES_MAX = 50;

export const SUPERADMIN_MESSAGES = {
  planRequired: "Elegí un plan pago",
  extraLocalesInvalid: "La cantidad de locales extra debe ser un número entero mayor o igual a 0",
  extraLocalesProOnly: "Los locales extra son solo para Pro",
  dateInvalid: "Elegí una fecha válida (AAAA-MM-DD)",
  dateMustBeAfterBase: "La fecha de vencimiento debe ser posterior al vencimiento actual y futura",
  methodInvalid: "Elegí efectivo o transferencia",
  amountInvalid: "El monto debe ser mayor o igual a 0",
  noteTooLong: `La nota puede tener hasta ${MANUAL_PAYMENT_NOTE_MAX_LENGTH} caracteres`,
  mpSubscriptionActive: "Tiene una suscripción activa de Mercado Pago. Cancelala primero para no cobrarle dos veces.",
  supportForbidden: "Esto se maneja desde el panel de Sale Comanda",
  supportOwnerForbidden: "En modo soporte no se puede modificar o eliminar al dueño",
  supportLinkExpired: "El link de soporte venció. Volvé a entrar desde el panel.",
  supportSessionExpired: "Tu sesión de soporte terminó.",
  manualPlanActive: (dayMonth: string) => `Tu plan está pago hasta el ${dayMonth}. Escribinos si querés cambiarlo.`,
} as const;

export const manualPaymentPeriodSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("month") }),
  z.object({ kind: z.literal("year") }),
  z.object({
    kind: z.literal("until"),
    date: z.string().refine(isCalendarDateKey, SUPERADMIN_MESSAGES.dateInvalid),
  }),
]);

export type ManualPaymentPeriod = z.infer<typeof manualPaymentPeriodSchema>;

/** Body of `POST /api/superadmin/accounts/:id/manual-payments`. */
export const createManualPaymentSchema = z.object({
  plan: z.enum(PAID_PLAN_IDS, SUPERADMIN_MESSAGES.planRequired),
  extraLocales: z
    .number()
    .int(SUPERADMIN_MESSAGES.extraLocalesInvalid)
    .min(0, SUPERADMIN_MESSAGES.extraLocalesInvalid)
    .max(EXTRA_LOCALES_MAX, SUPERADMIN_MESSAGES.extraLocalesInvalid)
    .default(0),
  period: manualPaymentPeriodSchema,
  method: z.enum(MANUAL_PAYMENT_METHODS, SUPERADMIN_MESSAGES.methodInvalid),
  amountCents: z.number().int(SUPERADMIN_MESSAGES.amountInvalid).min(0, SUPERADMIN_MESSAGES.amountInvalid).nullable().optional(),
  note: z
    .string()
    .trim()
    .max(MANUAL_PAYMENT_NOTE_MAX_LENGTH, SUPERADMIN_MESSAGES.noteTooLong)
    .transform((value) => (value === "" ? null : value))
    .nullable()
    .optional(),
});

export type CreateManualPaymentInput = z.infer<typeof createManualPaymentSchema>;

/** Body of `POST /api/superadmin/support-sessions`. */
export const createSupportSessionSchema = z.object({
  restaurantId: z.string().trim().min(1, "Elegí un local"),
});

export type CreateSupportSessionInput = z.infer<typeof createSupportSessionSchema>;

const optionalString = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema.optional());

/** Query of `GET /api/superadmin/accounts`. */
export const superadminAccountsQuerySchema = z.object({
  q: optionalString(z.string().trim().max(100)),
  filter: optionalString(z.enum(SUPERADMIN_ACCOUNT_FILTERS)),
  page: optionalString(z.coerce.number().int().positive()).transform((page) => page ?? 1),
  limit: optionalString(z.coerce.number().int().positive().max(100)).transform((limit) => limit ?? 25),
});

export type SuperadminAccountsQuery = z.infer<typeof superadminAccountsQuerySchema>;

/** Query of `GET /api/superadmin/audit`. */
export const superadminAuditQuerySchema = z.object({
  accountId: optionalString(z.string().trim().min(1)),
  origin: optionalString(z.enum(AUDIT_ORIGINS)),
  from: optionalString(z.string().refine(isCalendarDateKey, SUPERADMIN_MESSAGES.dateInvalid)),
  cursor: optionalString(z.string().trim().min(1)),
  limit: optionalString(z.coerce.number().int().positive().max(100)).transform((limit) => limit ?? 40),
});

export type SuperadminAuditQuery = z.infer<typeof superadminAuditQuerySchema>;

/**
 * Computes `[periodStart, paidUntil]` for a manual payment.
 * Base is `max(currentPaidUntil, now)`. For `until`, the date is interpreted as the end of that
 * calendar day in Buenos Aires (`23:59:59.999`) so it formats as the chosen date and must be strictly
 * after `base`. Returns `null` when an `until` date is not after `base`.
 */
export function computeManualPaidUntil(input: {
  currentPaidUntil: Date | null;
  now: Date;
  period: ManualPaymentPeriod;
}): { periodStart: Date; paidUntil: Date } | null {
  const base =
    input.currentPaidUntil && input.currentPaidUntil.getTime() > input.now.getTime()
      ? input.currentPaidUntil
      : input.now;

  if (input.period.kind === "month") {
    return { periodStart: base, paidUntil: addBillingCycle(base, "monthly") };
  }
  if (input.period.kind === "year") {
    return { periodStart: base, paidUntil: addBillingCycle(base, "annual") };
  }
  const [, endMs] = localDayRange(input.period.date);
  const paidUntil = new Date(endMs - 1);
  if (paidUntil.getTime() <= base.getTime()) return null;
  return { periodStart: base, paidUntil };
}

/** True when `paidUntil` is in the future and within `MANUAL_EXPIRY_BADGE_DAYS` (≤ 7 days). */
export function isManualPlanExpiringSoon(paidUntil: Date | string | null, now: Date): boolean {
  if (!paidUntil) return false;
  const target = typeof paidUntil === "string" ? new Date(paidUntil) : paidUntil;
  if (Number.isNaN(target.getTime()) || target.getTime() <= now.getTime()) return false;
  return billingDaysLeft(target, now) <= MANUAL_EXPIRY_BADGE_DAYS;
}

/**
 * Whether the admin should show the daily manual-plan expiry popup right now:
 * only for the real owner (never in support mode), within the last 3 days before expiry,
 * and at most once per Buenos Aires calendar day.
 */
export function shouldShowExpiryPopupToday(input: {
  paidUntil: Date | string | null;
  now: Date;
  dismissedDateKey: string | null;
  isOwner: boolean;
  isSupport: boolean;
}): boolean {
  if (!input.isOwner || input.isSupport || !input.paidUntil) return false;
  const target = typeof input.paidUntil === "string" ? new Date(input.paidUntil) : input.paidUntil;
  if (Number.isNaN(target.getTime()) || target.getTime() <= input.now.getTime()) return false;
  const daysLeft = billingDaysLeft(target, input.now);
  if (daysLeft <= 0 || daysLeft > MANUAL_EXPIRY_POPUP_DAYS) return false;
  return input.dismissedDateKey !== localDateKey(input.now.getTime());
}

/** Formats a date as `DD/MM` in `America/Argentina/Buenos_Aires`. */
export function formatDayMonthAr(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const [, month, day] = localDateKey(d.getTime()).split("-");
  return `${day}/${month}`;
}

/** Formats a date as `DD/MM/YYYY` in `America/Argentina/Buenos_Aires`. */
export function formatFullDateAr(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const [year, month, day] = localDateKey(d.getTime()).split("-");
  return `${day}/${month}/${year}`;
}

// ---------------------------------------------------------------------------------------------
// API response types
// ---------------------------------------------------------------------------------------------

/** Present on `GET /api/restaurants/me` only while signed in as a support session. */
export interface SupportSessionInfo {
  expiresAt: string;
  restaurantName: string;
}

/** Present on `GET /api/restaurants/me` only for the owner when a manual plan expires in ≤ 7 days. */
export interface PlanExpiryInfo {
  paidUntil: string;
  source: "manual";
}

export type AccountBillingSource = "mp" | "manual" | "none";

export interface SuperadminAccountSummary {
  id: string;
  name: string;
  slug: string | null;
  ownerName: string;
  ownerEmail: string;
  localesCount: number;
  pausedLocalesCount: number;
  extraLocales: number;
  plan: string;
  billingSource: AccountBillingSource;
  effectivePaidUntil: string | null;
  expiringSoon: boolean;
  createdAt: string;
}

export interface SuperadminAccountList {
  accounts: SuperadminAccountSummary[];
  page: number;
  limit: number;
  total: number;
  kpis: {
    totalAccounts: number;
    manualPaidAccounts: number;
    expiringSoonAccounts: number;
  };
}

export interface SuperadminAccountLocale {
  id: string;
  name: string;
  slug: string;
  paused: boolean;
  productsCount: number;
  createdAt: string;
}

export interface SuperadminSupportSession {
  id: string;
  accountId: string;
  accountName: string;
  restaurantId: string;
  restaurantName: string;
  actorEmail: string;
  createdAt: string;
  expiresAt: string;
}

export interface ManualPaymentRecord {
  id: string;
  plan: PaidPlanId;
  extraLocales: number;
  periodStart: string;
  paidUntil: string;
  method: ManualPaymentMethod;
  amountCents: number | null;
  note: string | null;
  createdByEmail: string;
  createdAt: string;
}

export interface SuperadminAccountDetail {
  id: string;
  name: string;
  ownerName: string;
  ownerEmail: string;
  plan: string;
  extraLocales: number;
  maxLocales: number | null;
  manualPaidUntil: string | null;
  billingSource: AccountBillingSource;
  expiringSoon: boolean;
  mpSubscription: {
    status: string;
    plan: string;
    cycle: string;
    paidUntil: string | null;
    isOpen: boolean;
  } | null;
  locales: SuperadminAccountLocale[];
  supportSessions: SuperadminSupportSession[];
  manualPayments: ManualPaymentRecord[];
  createdAt: string;
}

export interface SuperadminAuditEntry {
  id: string;
  at: string;
  origin: AuditOrigin;
  actorEmail: string;
  accountId: string;
  accountName: string | null;
  restaurantId: string | null;
  restaurantName: string | null;
  supportSessionId: string | null;
  action: string;
  label: string;
  detail: string | null;
  result: AuditResult;
  status: number;
}

export interface SuperadminAuditList {
  entries: SuperadminAuditEntry[];
  nextCursor: string | null;
}
