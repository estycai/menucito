import {
  PLAN_IDS,
  PLAN_LIMITS,
  formatArs,
  planChargeCents,
  planLimitsFor,
  planName,
  type AccountSummary,
  type PlanId,
  type PlanLimits,
} from "@menucito/shared";

export { planName };

const PLAN_TAGLINES: Readonly<Record<PlanId, string>> = {
  free: "Para probar tu menú digital",
  basic: "Para tomar pedidos todos los días",
  pro: "Para locales que quieren más",
};

/** Plan features that can be locked (boolean flags of `PlanLimits`). */
export type PlanFeature = {
  [K in keyof PlanLimits]: PlanLimits[K] extends boolean ? K : never;
}[keyof PlanLimits];

/** The cheapest plan that includes `feature` (the one a lock points to). */
export function requiredPlanFor(feature: PlanFeature): PlanId {
  return PLAN_IDS.find((plan) => PLAN_LIMITS[plan][feature]) ?? "pro";
}

/** Whether `plan` includes `feature`; unknown plans get the most restrictive limits. */
export function planHas(plan: string, feature: PlanFeature): boolean {
  return planLimitsFor(plan)[feature];
}

/**
 * What "Agregar local" does for an owner: add one, add one as a paid extra locale (Pro, with a confirmation),
 * go to the plans page (a higher plan has room), or ask for more by contact.
 */
export type AddLocaleAction = "add" | "extra" | "upgrade" | "contact";

export function addLocaleAction(account: Pick<AccountSummary, "plan" | "localesUsage">): AddLocaleAction {
  const { canAdd, max } = account.localesUsage;
  if (canAdd) return "add";
  if (planLimitsFor(account.plan).extraLocales) return "extra";
  // A higher plan helps only when it allows more than the current cap (an override above it needs a person).
  const proMax = PLAN_LIMITS.pro.maxLocales;
  return max !== null && proMax > max ? "upgrade" : "contact";
}

/** "Tu plan pasa a $X por mes desde el próximo cobro" for a Pro owner adding one more extra locale. */
export function extraLocaleConfirmText(extraLocales: number): string {
  return `Tu plan pasa a ${formatArs(planChargeCents("pro", "monthly", extraLocales + 1))} por mes desde el próximo cobro.`;
}

/** One-line pitch under the plan name. */
export function planTagline(plan: PlanId): string {
  return PLAN_TAGLINES[plan];
}

function localesText(max: number): string {
  return `Hasta ${max} ${max === 1 ? "local" : "locales"}`;
}

/** What a plan includes, as display lines. Limits come from `PLAN_LIMITS`. */
export function planFeatures(plan: PlanId): string[] {
  const limits = PLAN_LIMITS[plan];
  const features: string[] = [];
  if (plan === "basic") features.push("Todo lo del plan Gratis");
  if (plan === "pro") features.push("Todo lo del plan Común");
  features.push(limits.maxProducts === null ? "Productos ilimitados" : `Hasta ${limits.maxProducts} productos en el menú`);
  if (plan === "free") {
    features.push("Link propio de tu menú y una foto por producto");
    features.push(`Hasta ${limits.maxMonthlyOrders} pedidos online por mes`);
    features.push("Envío con tarifa fija");
    return features;
  }
  if (plan === "basic") {
    features.push("Pedidos online ilimitados", "Envío por zonas con mapa", "Cajas y arqueos", "Repartidores y propinas");
    features.push(`Hasta ${limits.maxMembers} usuarios`, "Clientes e integración de WhatsApp");
    return features;
  }
  features.push(localesText(limits.maxLocales), "Locales extra por un adicional", "Usuarios ilimitados");
  features.push("Variantes y adicionales", "Cupones de descuento", "Colores propios en tu menú público", "Reportes de ventas, repartidores y cajas");
  return features;
}

/** A cell of the comparison table: included, not included, a text, or "coming soon". */
export type ComparisonCell = boolean | "soon" | { text: string };

export interface ComparisonRow {
  label: string;
  cells: Record<PlanId, ComparisonCell>;
}

function row(label: string, cell: (limits: PlanLimits, plan: PlanId) => ComparisonCell): ComparisonRow {
  return {
    label,
    cells: Object.fromEntries(PLAN_IDS.map((plan) => [plan, cell(PLAN_LIMITS[plan], plan)])) as Record<PlanId, ComparisonCell>,
  };
}

const countText = (max: number | null, unlimited: string, prefix = "Hasta ") =>
  ({ text: max === null ? unlimited : `${prefix}${max}` }) as const;

/** Rows of the plan comparison table. Limits come from `PLAN_LIMITS`. */
export function planComparison(): ComparisonRow[] {
  return [
    row("Productos en el menú", (l) => countText(l.maxProducts, "Ilimitados")),
    row("Pedidos online por mes", (l) => countText(l.maxMonthlyOrders, "Ilimitados")),
    row("Locales", (l) => ({ text: l.extraLocales ? `${l.maxLocales} + extras` : String(l.maxLocales) })),
    row("Usuarios (dueño incluido)", (l) => countText(l.maxMembers, "Ilimitados", "")),
    row("Link propio y foto por producto", () => true),
    row("Envío por zonas (mapa)", (l) => l.deliveryZones),
    row("Cajas y arqueos", (l) => l.cashRegister),
    row("Repartidores y propinas", (l) => l.couriers),
    row("Clientes y WhatsApp", (l) => l.customers),
    row("Variantes y adicionales", (l) => l.variantsAndAddons),
    row("Cupones de descuento", (l) => l.coupons),
    row("Colores propios del menú", (l) => l.customColors),
    row("Reportes de ventas", (l) => l.reports),
    row("Sin \"Hecho con Sale Comanda\"", (l) => !l.poweredByBadge),
    row("Stock y recetas", (_l, plan) => (plan === "pro" ? "soon" : false)),
  ];
}
