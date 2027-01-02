/**
 * Limits per plan. This is the only place where plan limit values and prices live: services enforce them,
 * the admin and the landing show them and tests read them from here (spec 25).
 */
export interface PlanLimits {
  /** Locales included in the plan (before extra locales). */
  maxLocales: number;
  /** Maximum number of products, or `null` for unlimited. Only creation is limited. */
  maxProducts: number | null;
  /** Online (public) orders per calendar month per locale, or `null` for unlimited. Manual orders never count. */
  maxMonthlyOrders: number | null;
  /** Whether delivery can be quoted by zones (Google Maps); otherwise only the flat fee applies. */
  deliveryZones: boolean;
  /** Whether the cash drawer and its arqueos are available. */
  cashRegister: boolean;
  /** Whether couriers (and their tips) are available. */
  couriers: boolean;
  /** Active members per account, owner included, or `null` for unlimited. */
  maxMembers: number | null;
  /** Whether the Customers section and the WhatsApp integration are available. */
  customers: boolean;
  /** Whether products can have variants and addon groups. */
  variantsAndAddons: boolean;
  /** Whether the menu can use custom background and primary colors (otherwise the Sale Comanda defaults apply). */
  customColors: boolean;
  /** Whether the Reports section is available. */
  reports: boolean;
  /** Whether discount coupons are available (spec 28a). */
  coupons: boolean;
  /** Whether the public menu shows "Hecho con Sale Comanda". */
  poweredByBadge: boolean;
  /** Whether locales beyond `maxLocales` can be added for an extra charge. */
  extraLocales: boolean;
}

export type PlanId = "free" | "basic" | "pro";

export const PLAN_LIMITS: Readonly<Record<PlanId, PlanLimits>> = {
  free: {
    maxLocales: 1,
    maxProducts: 15,
    maxMonthlyOrders: 50,
    deliveryZones: false,
    cashRegister: false,
    couriers: false,
    maxMembers: 1,
    customers: false,
    variantsAndAddons: false,
    customColors: false,
    reports: false,
    coupons: false,
    poweredByBadge: true,
    extraLocales: false,
  },
  basic: {
    maxLocales: 1,
    maxProducts: 80,
    maxMonthlyOrders: null,
    deliveryZones: true,
    cashRegister: true,
    couriers: true,
    maxMembers: 3,
    customers: true,
    variantsAndAddons: false,
    customColors: false,
    reports: false,
    coupons: false,
    poweredByBadge: false,
    extraLocales: false,
  },
  pro: {
    maxLocales: 2,
    maxProducts: null,
    maxMonthlyOrders: null,
    deliveryZones: true,
    cashRegister: true,
    couriers: true,
    maxMembers: null,
    customers: true,
    variantsAndAddons: true,
    customColors: true,
    reports: true,
    coupons: true,
    poweredByBadge: false,
    extraLocales: true,
  },
};

/** Every plan id, cheapest first, derived from `PLAN_LIMITS` (a `Record<PlanId, ...>`, so it cannot miss one). */
export const PLAN_IDS = Object.keys(PLAN_LIMITS) as [PlanId, ...PlanId[]];

/** Display name of each plan. Never "Básico". */
export const PLAN_NAMES: Readonly<Record<PlanId, string>> = { free: "Gratis", basic: "Común", pro: "Pro" };

/** How often a paid plan is billed. */
export type BillingCycle = "monthly" | "annual";

/** Price of something billed per month, in ARS cents: monthly cycle, and per month on the annual cycle. */
export interface MonthlyPrice {
  monthlyCents: number;
  annualMonthlyCents: number;
}

/**
 * Explicit prices of each plan, in ARS cents. The annual price doubles the estimated cost of its locales
 * (after the Mercado Pago fee); the monthly one is about 15% above it.
 */
export const PLAN_PRICES: Readonly<Record<PlanId, MonthlyPrice>> = {
  free: { monthlyCents: 0, annualMonthlyCents: 0 },
  basic: { monthlyCents: 699_000, annualMonthlyCents: 609_000 },
  pro: { monthlyCents: 1_399_000, annualMonthlyCents: 1_219_000 },
};

/** Price of each locale beyond the included ones (Pro only), in ARS cents. */
export const EXTRA_LOCAL_PRICE: Readonly<MonthlyPrice> = { monthlyCents: 699_000, annualMonthlyCents: 609_000 };

/** Online orders left at which the owner starts seeing a warning (plans with a monthly cap). */
export const ORDERS_WARNING_REMAINING = 10;

function monthlyFor(price: MonthlyPrice, cycle: BillingCycle): number {
  return cycle === "monthly" ? price.monthlyCents : price.annualMonthlyCents;
}

/** Price per month of `plan` plus `extraLocales` for `cycle`, in ARS cents. */
export function planMonthlyEquivalentCents(plan: PlanId, cycle: BillingCycle, extraLocales = 0): number {
  const extras = PLAN_LIMITS[plan].extraLocales ? Math.max(0, extraLocales) : 0;
  return monthlyFor(PLAN_PRICES[plan], cycle) + extras * monthlyFor(EXTRA_LOCAL_PRICE, cycle);
}

/** What one charge of `plan` costs for `cycle`, in ARS cents (the annual cycle is one charge for 12 months). */
export function planChargeCents(plan: PlanId, cycle: BillingCycle, extraLocales = 0): number {
  return planMonthlyEquivalentCents(plan, cycle, extraLocales) * (cycle === "annual" ? 12 : 1);
}

/** What the annual cycle saves against twelve monthly charges, in ARS cents. */
export function planAnnualSavingsCents(plan: PlanId, extraLocales = 0): number {
  return planChargeCents(plan, "monthly", extraLocales) * 12 - planChargeCents(plan, "annual", extraLocales);
}

/** Whether `value` is a known plan id. */
export function isPlanId(value: string): value is PlanId {
  return Object.hasOwn(PLAN_LIMITS, value);
}

/** Limits of `plan`; unknown values get the most restrictive plan (`free`). */
export function planLimitsFor(plan: string): PlanLimits {
  return isPlanId(plan) ? PLAN_LIMITS[plan] : PLAN_LIMITS.free;
}

/** Display name of `plan`; unknown values show as the most restrictive plan, like `planLimitsFor`. */
export function planName(plan: string): string {
  return PLAN_NAMES[isPlanId(plan) ? plan : "free"];
}

/**
 * Max locales allowed for an account: the manual override wins; otherwise the included locales plus the
 * contracted extra ones on plans that allow them. Never `null` today, kept nullable for overrides.
 */
export function maxLocalesFor(account: {
  plan: string;
  maxLocalesOverride?: number | null;
  extraLocales?: number | null;
}): number | null {
  if (account.maxLocalesOverride !== undefined && account.maxLocalesOverride !== null) return account.maxLocalesOverride;
  const limits = planLimitsFor(account.plan);
  return limits.maxLocales + (limits.extraLocales ? Math.max(0, account.extraLocales ?? 0) : 0);
}

/** How many locales an account uses against its cap; `max` is `null` when unlimited. */
export interface LocalesUsage {
  used: number;
  max: number | null;
  canAdd: boolean;
}

/** Paused locales do not count as used: they are the ones a downgrade switched off (spec 20c). */
export function localesUsage(
  account: { plan: string; maxLocalesOverride?: number | null; extraLocales?: number | null },
  locales: readonly { paused: boolean }[],
): LocalesUsage {
  const used = locales.filter((locale) => !locale.paused).length;
  const max = maxLocalesFor(account);
  return { used, max, canAdd: max === null || used < max };
}

/** The `max` oldest locales: what stays active by default. `locales` must come oldest first, as the API lists them. */
export function pickLocalesToKeep<T extends { id: string }>(locales: readonly T[], max: number | null): string[] {
  return (max === null ? locales : locales.slice(0, Math.max(0, max))).map((locale) => locale.id);
}
