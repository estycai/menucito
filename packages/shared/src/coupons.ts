import { z } from "zod";
import { formatArs } from "./catalog";
import { normalizeArWhatsapp } from "./restaurant";
import { MAX_MONEY_CENTS } from "./settings";
import { isCalendarDateKey, localDateKey } from "./time";

export const COUPON_KINDS = ["percent", "fixed"] as const;
export type CouponKind = (typeof COUPON_KINDS)[number];

export const COUPON_SCOPES = ["all", "items"] as const;
export type CouponScope = (typeof COUPON_SCOPES)[number];

export const COUPON_AUDIENCES = ["everyone", "linked"] as const;
export type CouponAudience = (typeof COUPON_AUDIENCES)[number];

export const COUPON_STATUSES = ["active", "scheduled", "exhausted", "expired", "inactive"] as const;
export type CouponStatus = (typeof COUPON_STATUSES)[number];

export const COUPON_STATUS_LABELS: Readonly<Record<CouponStatus, string>> = {
  active: "Activo",
  scheduled: "Programado",
  exhausted: "Agotado",
  expired: "Vencido",
  inactive: "Desactivado",
};

export const COUPON_REJECT_REASONS = [
  "not_found",
  "expired",
  "exhausted",
  "customer_limit",
  "not_linked",
  "no_items",
  "below_minimum",
] as const;
export type CouponRejectReason = (typeof COUPON_REJECT_REASONS)[number];

export const COUPON_CODE_MIN_LENGTH = 3;
export const COUPON_CODE_MAX_LENGTH = 20;
export const COUPON_CODE_PATTERN = /^[A-Z0-9-]+$/;
export const COUPON_PAGE_SIZE = 20;
export const COUPON_ORDERS_PAGE_SIZE = 20;
export const COUPON_OFFER_MAX_CUSTOMERS = 50;
export const COUPON_MESSAGE_MAX_LENGTH = 1000;

export const COUPON_MESSAGE_VARIABLES = [
  "nombre",
  "local",
  "descuento",
  "codigo",
  "vencimiento",
  "link",
] as const;
export type CouponMessageVariable = (typeof COUPON_MESSAGE_VARIABLES)[number];
export const COUPON_MESSAGE_REQUIRED_VARIABLES: readonly CouponMessageVariable[] = ["codigo", "link"];

export const DEFAULT_COUPON_MESSAGE = [
  "¡Hola {nombre}! Hace un tiempo que no te vemos por {local}.",
  "",
  "Te regalamos {descuento} con el código {codigo}, válido hasta el {vencimiento}.",
  "",
  "Pedí acá: {link}",
].join("\n");

const DEFAULT_COUPON_MESSAGE_NO_EXPIRY = [
  "¡Hola {nombre}! Hace un tiempo que no te vemos por {local}.",
  "",
  "Te regalamos {descuento} con el código {codigo}.",
  "",
  "Pedí acá: {link}",
].join("\n");

const RANDOM_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export const COUPON_MESSAGES = {
  codeRequired: "Ingresá un código",
  codeLength: `El código debe tener entre ${COUPON_CODE_MIN_LENGTH} y ${COUPON_CODE_MAX_LENGTH} caracteres`,
  codeInvalid: "Usá solo letras sin tilde ni ñ, números y guiones",
  kindInvalid: "Elegí porcentaje o monto fijo",
  percentInvalid: "El porcentaje debe ser un entero entre 1 y 100",
  fixedInvalid: "Ingresá un monto mayor a $0",
  capInvalid: "El tope debe ser mayor a $0",
  scopeInvalid: "Elegí sobre qué se aplica",
  audienceInvalid: "Elegí quién puede usarlo",
  localesRequired: "Elegí al menos un local",
  targetsRequired: "Elegí al menos un producto o categoría",
  targetInvalid: "Elegí un producto o una categoría",
  minOrderInvalid: "La compra mínima debe ser mayor a $0",
  maxUsesInvalid: "El límite de usos debe ser al menos 1",
  maxUsesPerCustomerInvalid: "Los usos por cliente deben ser al menos 1",
  dateInvalid: "Fecha inválida",
  dateRangeInvalid: "La fecha hasta tiene que ser igual o posterior a la fecha desde",
  phoneInvalid: "Teléfono inválido",
  statusInvalid: "Estado inválido",
  pageInvalid: "Página inválida",
  updateEmpty: "Enviá al menos un cambio",
  customersRequired: "Elegí al menos un cliente",
  customersTooMany: `Podés elegir hasta ${COUPON_OFFER_MAX_CUSTOMERS} clientes por vez`,
  customerRequired: "Elegí un cliente",
  endsAtPast: "La fecha de vencimiento ya pasó",
  messageTooLong: `El mensaje puede tener hasta ${COUPON_MESSAGE_MAX_LENGTH} caracteres`,
  messageMissingVar: (v: string) => `El mensaje debe incluir {${v}}`,
  messageUnknownVar: (v: string) => `La variable {${v}} no existe`,
  not_found: "Ese cupón no existe o no está disponible.",
  expired: "Este cupón ya venció.",
  exhausted: "Este cupón se agotó.",
  customer_limit: "Ya usaste este cupón.",
  not_linked: "Este cupón no está disponible para tu teléfono.",
  no_items: "Este cupón no aplica a los productos de tu pedido.",
  below_minimum: (minOrderCents: number) => `Este cupón es para compras desde ${formatArs(minOrderCents)}.`,
} as const;

/** Human-readable Spanish message for a coupon rejection reason. */
export function couponRejectMessage(reason: CouponRejectReason, minOrderCents?: number | null): string {
  if (reason === "below_minimum") return COUPON_MESSAGES.below_minimum(minOrderCents ?? 0);
  return COUPON_MESSAGES[reason];
}

/** Normalizes a coupon code for lookup and storage: trimmed and uppercase. */
export function normalizeCouponCode(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * Generates a readable coupon code without ambiguous characters (0, O, 1, I, L) in the random suffix.
 * An optional prefix (e.g. a store or promo name) is stripped of diacritics and non-code characters.
 */
export function generateCouponCode(prefix?: string, random: () => number = Math.random): string {
  const cleanPrefix = (prefix ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  const suffixLen = cleanPrefix ? 4 : 8;
  let suffix = "";
  for (let i = 0; i < suffixLen; i++) {
    const idx = Math.floor(random() * RANDOM_ALPHABET.length) % RANDOM_ALPHABET.length;
    suffix += RANDOM_ALPHABET[idx]!;
  }
  if (!cleanPrefix) return suffix;

  const maxPrefixLen = COUPON_CODE_MAX_LENGTH - suffixLen - 1;
  const trimmedPrefix = cleanPrefix.slice(0, Math.max(0, maxPrefixLen)).replace(/-+$/, "");
  return trimmedPrefix ? `${trimmedPrefix}-${suffix}` : suffix;
}

export interface CouponDiscountTargetInput {
  kind: CouponKind;
  value: number;
  capCents?: number | null;
  scope: CouponScope;
  targetProductIds?: ReadonlySet<string> | readonly string[];
  targetCategoryIds?: ReadonlySet<string> | readonly string[];
}

export interface CouponDiscountLineInput {
  lineId?: string;
  productId: string | null;
  categoryId?: string | null;
  subtotalCents: number;
}

export interface CouponDiscountLineResult {
  lineId?: string;
  productId: string | null;
  eligible: boolean;
  discountCents: number;
}

export interface CouponDiscountResult {
  discountCents: number;
  eligibleCents: number;
  lines: CouponDiscountLineResult[];
}

function toSet(input?: ReadonlySet<string> | readonly string[]): ReadonlySet<string> {
  if (!input) return new Set();
  return input instanceof Set ? input : new Set(input);
}

/**
 * Pure discount calculation over order product lines (variants and addons included; shipping and tip
 * are never touched). Percent discounts round down to whole pesos before applying the optional cap.
 * Fixed discounts apply once per order and never exceed the eligible base.
 */
export function couponDiscount(input: {
  coupon: CouponDiscountTargetInput;
  lines: readonly CouponDiscountLineInput[];
}): CouponDiscountResult {
  const { coupon, lines } = input;
  const productSet = coupon.scope === "items" ? toSet(coupon.targetProductIds) : null;
  const categorySet = coupon.scope === "items" ? toSet(coupon.targetCategoryIds) : null;

  const evaluated = lines.map((line) => {
    const subtotal = Math.max(0, Math.round(line.subtotalCents));
    const eligible =
      coupon.scope === "all"
        ? true
        : Boolean(
            (line.productId && productSet?.has(line.productId)) ||
              (line.categoryId && categorySet?.has(line.categoryId)),
          );
    return { line, subtotal, eligible };
  });

  const eligibleCents = evaluated.reduce((sum, entry) => sum + (entry.eligible ? entry.subtotal : 0), 0);
  if (eligibleCents <= 0) {
    return {
      discountCents: 0,
      eligibleCents: 0,
      lines: evaluated.map(({ line, eligible }) => ({
        ...(line.lineId !== undefined ? { lineId: line.lineId } : {}),
        productId: line.productId,
        eligible,
        discountCents: 0,
      })),
    };
  }

  let discountCents: number;
  if (coupon.kind === "percent") {
    // Round down to whole pesos (multiple of 100 cents), then apply optional cap.
    const raw = Math.floor((eligibleCents * coupon.value) / 10_000) * 100;
    const capped = coupon.capCents != null ? Math.min(raw, Math.max(0, coupon.capCents)) : raw;
    discountCents = Math.min(capped, eligibleCents);
  } else {
    discountCents = Math.min(Math.max(0, coupon.value), eligibleCents);
  }

  // Distribute proportionally across eligible lines so per-line previews add up to discountCents.
  let remaining = discountCents;
  const eligibleIndices = evaluated
    .map((entry, idx) => (entry.eligible && entry.subtotal > 0 ? idx : -1))
    .filter((idx) => idx >= 0);

  const lineDiscounts = new Array<number>(evaluated.length).fill(0);
  for (let i = 0; i < eligibleIndices.length; i++) {
    const idx = eligibleIndices[i]!;
    const entry = evaluated[idx]!;
    if (i === eligibleIndices.length - 1) {
      lineDiscounts[idx] = Math.min(remaining, entry.subtotal);
    } else {
      const share = Math.min(Math.floor((discountCents * entry.subtotal) / eligibleCents), remaining, entry.subtotal);
      lineDiscounts[idx] = share;
      remaining -= share;
    }
  }

  return {
    discountCents,
    eligibleCents,
    lines: evaluated.map(({ line, eligible }, idx) => ({
      ...(line.lineId !== undefined ? { lineId: line.lineId } : {}),
      productId: line.productId,
      eligible,
      discountCents: lineDiscounts[idx] ?? 0,
    })),
  };
}

function toDateKey(value: string | number | Date | null | undefined): string | null {
  if (value == null) return null;
  if (typeof value === "string") return value;
  const ms = typeof value === "number" ? value : value.getTime();
  return localDateKey(ms);
}

export interface CouponStatusInput {
  active: boolean;
  startsAt?: string | number | Date | null;
  endsAt?: string | number | Date | null;
  maxUses?: number | null;
  usedCount: number;
}

/**
 * Computes coupon status in priority order:
 * `inactive` -> `expired` -> `exhausted` -> `scheduled` -> `active`.
 * Dates are Argentina calendar days: `startsAt` starts at 00:00 and `endsAt` includes the full day.
 */
export function couponStatus(coupon: CouponStatusInput, now: Date | number = new Date()): CouponStatus {
  if (!coupon.active) return "inactive";
  const today = localDateKey(typeof now === "number" ? now : now.getTime());
  const endsKey = toDateKey(coupon.endsAt);
  if (endsKey && today > endsKey) return "expired";
  if (coupon.maxUses != null && coupon.usedCount >= coupon.maxUses) return "exhausted";
  const startsKey = toDateKey(coupon.startsAt);
  if (startsKey && today < startsKey) return "scheduled";
  return "active";
}

/** Short human summary of a coupon's discount (e.g. "20%, hasta $5.000" or "$3.000"). */
export function couponSummary(coupon: { kind: CouponKind; value: number; capCents?: number | null }): string {
  if (coupon.kind === "percent") {
    return coupon.capCents != null ? `${coupon.value}%, hasta ${formatArs(coupon.capCents)}` : `${coupon.value}%`;
  }
  return formatArs(coupon.value);
}

/**
 * Generates a personal code for a special coupon (spec 28b): first name without accents (up to 8
 * A-Z letters, falling back to `CLIENTE`) + `-` + 4 non-ambiguous random characters.
 */
export function specialCouponCode(name: string, random: () => number = Math.random): string {
  const firstWord = name.trim().split(/\s+/)[0] ?? "";
  const letters = firstWord
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, 8);
  const prefix = letters || "CLIENTE";
  let suffix = "";
  for (let i = 0; i < 4; i++) {
    const idx = Math.floor(random() * RANDOM_ALPHABET.length) % RANDOM_ALPHABET.length;
    suffix += RANDOM_ALPHABET[idx]!;
  }
  return `${prefix}-${suffix}`;
}

export interface CouponMessageData {
  customerName: string;
  restaurantName: string;
  kind: CouponKind;
  value: number;
  capCents?: number | null;
  scope: CouponScope;
  code: string;
  endsAt: string | null;
  link: string;
}

function formatCouponDateAr(dateKey: string): string {
  const [y, m, d] = dateKey.split("-");
  return `${d}/${m}/${y}`;
}

function formatCouponDiscountPhrase(data: Pick<CouponMessageData, "kind" | "value" | "capCents" | "scope">): string {
  const base =
    data.kind === "percent"
      ? `${data.value}% de descuento${data.capCents != null ? ` (hasta ${formatArs(data.capCents)})` : ""}`
      : `${formatArs(data.value)} de descuento`;
  return data.scope === "items" ? `${base} en productos seleccionados` : base;
}

/**
 * Renders the WhatsApp offer message for a customer (spec 28b). Empty/null `template` uses the
 * default message, which omits `, válido hasta el {vencimiento}` when the coupon does not expire.
 */
export function renderCouponMessage(template: string | null | undefined, data: CouponMessageData): string {
  const trimmed = template?.trim() ?? "";
  const source = trimmed
    ? trimmed
    : data.endsAt
      ? DEFAULT_COUPON_MESSAGE
      : DEFAULT_COUPON_MESSAGE_NO_EXPIRY;
  const firstName = data.customerName.trim().split(/\s+/)[0] || "cliente";
  const values: Record<CouponMessageVariable, string> = {
    nombre: firstName,
    local: data.restaurantName,
    descuento: formatCouponDiscountPhrase(data),
    codigo: data.code,
    vencimiento: data.endsAt ? formatCouponDateAr(data.endsAt) : "sin vencimiento",
    link: data.link,
  };
  return source.replace(/\{([a-z]+)\}/g, (match, key: string) =>
    key in values ? values[key as CouponMessageVariable] : match,
  );
}

// ---------------------------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------------------------

export const couponCodeSchema = z
  .string(COUPON_MESSAGES.codeRequired)
  .transform(normalizeCouponCode)
  .refine((code) => code.length >= COUPON_CODE_MIN_LENGTH && code.length <= COUPON_CODE_MAX_LENGTH, COUPON_MESSAGES.codeLength)
  .refine((code) => COUPON_CODE_PATTERN.test(code), COUPON_MESSAGES.codeInvalid);

export const couponTargetSchema = z
  .object({
    restaurantId: z.string().min(1),
    productId: z.string().min(1).nullable().optional().default(null),
    categoryId: z.string().min(1).nullable().optional().default(null),
  })
  .refine((t) => (t.productId !== null) !== (t.categoryId !== null), COUPON_MESSAGES.targetInvalid);

export type CouponTargetInput = z.infer<typeof couponTargetSchema>;

const optionalDateKey = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((value) => (value ? value : null))
  .refine((value) => value === null || isCalendarDateKey(value), COUPON_MESSAGES.dateInvalid);

const patchDateKey = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((value) => (value === undefined ? undefined : value ? value : null))
  .refine((value) => value === undefined || value === null || isCalendarDateKey(value), COUPON_MESSAGES.dateInvalid);

const customerPhoneListSchema = z
  .array(z.string().trim().min(1))
  .default([])
  .transform((phones, ctx) => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of phones) {
      const normalized = normalizeArWhatsapp(raw);
      if (!normalized) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: COUPON_MESSAGES.phoneInvalid });
        return z.NEVER;
      }
      if (!seen.has(normalized)) {
        seen.add(normalized);
        out.push(normalized);
      }
    }
    return out;
  });

const positiveMoneyNullable = (message: string) =>
  z.number(message).int(message).min(1, message).max(MAX_MONEY_CENTS, message).nullable().optional().default(null);

const positiveIntNullable = (message: string) =>
  z.number(message).int(message).min(1, message).nullable().optional();

export const createCouponSchema = z
  .object({
    code: couponCodeSchema,
    kind: z.enum(COUPON_KINDS, COUPON_MESSAGES.kindInvalid),
    value: z.number().int(),
    capCents: positiveMoneyNullable(COUPON_MESSAGES.capInvalid),
    scope: z.enum(COUPON_SCOPES, COUPON_MESSAGES.scopeInvalid).default("all"),
    audience: z.enum(COUPON_AUDIENCES, COUPON_MESSAGES.audienceInvalid).default("everyone"),
    allLocales: z.boolean().default(true),
    restaurantIds: z.array(z.string().min(1)).default([]),
    targets: z.array(couponTargetSchema).default([]),
    customerPhones: customerPhoneListSchema,
    minOrderCents: positiveMoneyNullable(COUPON_MESSAGES.minOrderInvalid),
    maxUses: positiveIntNullable(COUPON_MESSAGES.maxUsesInvalid).default(null),
    maxUsesPerCustomer: positiveIntNullable(COUPON_MESSAGES.maxUsesPerCustomerInvalid).default(1),
    startsAt: optionalDateKey,
    endsAt: optionalDateKey,
    active: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    if (val.kind === "percent") {
      if (val.value < 1 || val.value > 100) {
        ctx.addIssue({ code: "custom", path: ["value"], message: COUPON_MESSAGES.percentInvalid });
      }
    } else if (val.value < 1 || val.value > MAX_MONEY_CENTS) {
      ctx.addIssue({ code: "custom", path: ["value"], message: COUPON_MESSAGES.fixedInvalid });
    }
    if (!val.allLocales && val.restaurantIds.length === 0) {
      ctx.addIssue({ code: "custom", path: ["restaurantIds"], message: COUPON_MESSAGES.localesRequired });
    }
    if (val.scope === "items" && val.targets.length === 0) {
      ctx.addIssue({ code: "custom", path: ["targets"], message: COUPON_MESSAGES.targetsRequired });
    }
    if (val.startsAt && val.endsAt && val.startsAt > val.endsAt) {
      ctx.addIssue({ code: "custom", path: ["endsAt"], message: COUPON_MESSAGES.dateRangeInvalid });
    }
  })
  .transform((val) => ({
    ...val,
    capCents: val.kind === "percent" ? val.capCents : null,
    restaurantIds: val.allLocales ? [] : [...new Set(val.restaurantIds)],
    targets: val.scope === "items" ? val.targets : [],
    customerPhones: val.audience === "linked" ? val.customerPhones : [],
  }));

export type CreateCouponInput = z.infer<typeof createCouponSchema>;
export type CreateCouponRequest = z.input<typeof createCouponSchema>;

export const updateCouponSchema = z
  .object({
    code: couponCodeSchema.optional(),
    kind: z.enum(COUPON_KINDS, COUPON_MESSAGES.kindInvalid).optional(),
    value: z.number().int().optional(),
    capCents: z.number(COUPON_MESSAGES.capInvalid).int(COUPON_MESSAGES.capInvalid).min(1, COUPON_MESSAGES.capInvalid).max(MAX_MONEY_CENTS, COUPON_MESSAGES.capInvalid).nullable().optional(),
    scope: z.enum(COUPON_SCOPES, COUPON_MESSAGES.scopeInvalid).optional(),
    audience: z.enum(COUPON_AUDIENCES, COUPON_MESSAGES.audienceInvalid).optional(),
    allLocales: z.boolean().optional(),
    restaurantIds: z.array(z.string().min(1)).optional(),
    targets: z.array(couponTargetSchema).optional(),
    customerPhones: z
      .array(z.string().trim().min(1))
      .transform((phones, ctx) => {
        const out: string[] = [];
        const seen = new Set<string>();
        for (const raw of phones) {
          const normalized = normalizeArWhatsapp(raw);
          if (!normalized) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, message: COUPON_MESSAGES.phoneInvalid });
            return z.NEVER;
          }
          if (!seen.has(normalized)) {
            seen.add(normalized);
            out.push(normalized);
          }
        }
        return out;
      })
      .optional(),
    minOrderCents: z.number(COUPON_MESSAGES.minOrderInvalid).int(COUPON_MESSAGES.minOrderInvalid).min(1, COUPON_MESSAGES.minOrderInvalid).max(MAX_MONEY_CENTS, COUPON_MESSAGES.minOrderInvalid).nullable().optional(),
    maxUses: z.number(COUPON_MESSAGES.maxUsesInvalid).int(COUPON_MESSAGES.maxUsesInvalid).min(1, COUPON_MESSAGES.maxUsesInvalid).nullable().optional(),
    maxUsesPerCustomer: z.number(COUPON_MESSAGES.maxUsesPerCustomerInvalid).int(COUPON_MESSAGES.maxUsesPerCustomerInvalid).min(1, COUPON_MESSAGES.maxUsesPerCustomerInvalid).nullable().optional(),
    startsAt: patchDateKey,
    endsAt: patchDateKey,
    active: z.boolean().optional(),
  })
  .refine((val) => Object.values(val).some((v) => v !== undefined), COUPON_MESSAGES.updateEmpty)
  .superRefine((val, ctx) => {
    if (val.startsAt && val.endsAt && val.startsAt > val.endsAt) {
      ctx.addIssue({ code: "custom", path: ["endsAt"], message: COUPON_MESSAGES.dateRangeInvalid });
    }
    if (val.allLocales === false && val.restaurantIds && val.restaurantIds.length === 0) {
      ctx.addIssue({ code: "custom", path: ["restaurantIds"], message: COUPON_MESSAGES.localesRequired });
    }
    if (val.scope === "items" && val.targets && val.targets.length === 0) {
      ctx.addIssue({ code: "custom", path: ["targets"], message: COUPON_MESSAGES.targetsRequired });
    }
  });

export type UpdateCouponInput = z.infer<typeof updateCouponSchema>;
export type UpdateCouponRequest = z.input<typeof updateCouponSchema>;

const optionalParam = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema.optional());

export const couponListQuerySchema = z.object({
  q: optionalParam(z.string().trim().max(100)),
  status: optionalParam(z.enum(COUPON_STATUSES, COUPON_MESSAGES.statusInvalid)),
  restaurantId: optionalParam(z.string().min(1)),
  /** `offer` puts the coupons that can be offered first (spec 28b); newest first otherwise. */
  sort: optionalParam(z.enum(["offer"])),
  page: optionalParam(
    z.coerce.number(COUPON_MESSAGES.pageInvalid).int(COUPON_MESSAGES.pageInvalid).positive(COUPON_MESSAGES.pageInvalid),
  ).transform((p) => p ?? 1),
});

export type CouponListQuery = z.infer<typeof couponListQuerySchema>;

export const couponOrdersQuerySchema = z.object({
  page: optionalParam(
    z.coerce.number(COUPON_MESSAGES.pageInvalid).int(COUPON_MESSAGES.pageInvalid).positive(COUPON_MESSAGES.pageInvalid),
  ).transform((p) => p ?? 1),
});

export const couponCustomersQuerySchema = z.object({
  q: optionalParam(z.string().trim().max(100)),
  restaurantIds: optionalParam(z.string().trim()),
});

export const validateCouponItemSchema = z.object({
  productId: z.string().min(1),
  variantId: z.string().min(1).nullable().optional().default(null),
  quantity: z.number().int().min(1).max(20),
  addons: z
    .array(
      z.object({
        addonId: z.string().min(1),
        quantity: z.number().int().min(1).max(20),
      }),
    )
    .max(60)
    .optional()
    .default([]),
});

export const validateCouponRequestSchema = z.object({
  code: z.string().trim().min(1, COUPON_MESSAGES.codeRequired).max(30).transform(normalizeCouponCode),
  items: z.array(validateCouponItemSchema).min(1).max(30),
  phone: z
    .string()
    .trim()
    .nullable()
    .optional()
    .transform((val) => {
      if (!val) return null;
      return normalizeArWhatsapp(val) ?? null;
    }),
});

export type ValidateCouponRequest = z.infer<typeof validateCouponRequestSchema>;
export type ValidateCouponRequestInput = z.input<typeof validateCouponRequestSchema>;

// Spec 28b: offering coupons to customers & WhatsApp message template
const offerCustomerIdsSchema = z
  .array(z.string().min(1))
  .min(1, COUPON_MESSAGES.customersRequired)
  .max(COUPON_OFFER_MAX_CUSTOMERS, COUPON_MESSAGES.customersTooMany)
  .transform((ids) => [...new Set(ids)]);

export const offerCouponSchema = z.object({
  customerIds: offerCustomerIdsSchema,
});
export type OfferCouponInput = z.infer<typeof offerCouponSchema>;

export const specialCouponsSchema = z
  .object({
    customerIds: offerCustomerIdsSchema,
    kind: z.enum(COUPON_KINDS, COUPON_MESSAGES.kindInvalid),
    value: z.number().int(),
    endsAt: optionalDateKey,
  })
  .superRefine((val, ctx) => {
    if (val.kind === "percent") {
      if (val.value < 1 || val.value > 100) {
        ctx.addIssue({ code: "custom", path: ["value"], message: COUPON_MESSAGES.percentInvalid });
      }
    } else if (val.value < 1 || val.value > MAX_MONEY_CENTS) {
      ctx.addIssue({ code: "custom", path: ["value"], message: COUPON_MESSAGES.fixedInvalid });
    }
  });
export type SpecialCouponsInput = z.infer<typeof specialCouponsSchema>;
export type SpecialCouponsRequest = z.input<typeof specialCouponsSchema>;

export const markCouponOpenedSchema = z.object({
  customerId: z.string().min(1, COUPON_MESSAGES.customerRequired),
});
export type MarkCouponOpenedInput = z.infer<typeof markCouponOpenedSchema>;

const KNOWN_MESSAGE_VARS = new Set<string>(COUPON_MESSAGE_VARIABLES);

export const couponMessageSchema = z
  .object({
    message: z
      .string()
      .trim()
      .max(COUPON_MESSAGE_MAX_LENGTH, COUPON_MESSAGES.messageTooLong)
      .nullable()
      // The factory text is stored as null, so it keeps dropping the expiry when a coupon has none.
      .transform((value) => (value && value !== DEFAULT_COUPON_MESSAGE ? value : null)),
  })
  .superRefine((val, ctx) => {
    if (!val.message) return;
    const found = new Set<string>();
    for (const match of val.message.matchAll(/\{([^}]+)\}/g)) {
      const name = match[1]!;
      if (!KNOWN_MESSAGE_VARS.has(name)) {
        ctx.addIssue({ code: "custom", path: ["message"], message: COUPON_MESSAGES.messageUnknownVar(name) });
        return;
      }
      found.add(name);
    }
    for (const required of COUPON_MESSAGE_REQUIRED_VARIABLES) {
      if (!found.has(required)) {
        ctx.addIssue({ code: "custom", path: ["message"], message: COUPON_MESSAGES.messageMissingVar(required) });
      }
    }
  });
export type CouponMessageInput = z.infer<typeof couponMessageSchema>;

// ---------------------------------------------------------------------------------------------
// API response DTOs
// ---------------------------------------------------------------------------------------------

export interface CouponLocaleRef {
  id: string;
  name: string;
  paused: boolean;
}

export interface CouponListItem {
  id: string;
  code: string;
  kind: CouponKind;
  value: number;
  capCents: number | null;
  summary: string;
  scope: CouponScope;
  audience: CouponAudience;
  allLocales: boolean;
  locales: CouponLocaleRef[];
  minOrderCents: number | null;
  maxUses: number | null;
  maxUsesPerCustomer: number | null;
  usedCount: number;
  startsAt: string | null;
  endsAt: string | null;
  active: boolean;
  status: CouponStatus;
  canEdit: boolean;
  createdAt: number;
}

export interface CouponListResponse {
  items: CouponListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CouponTargetDetail {
  id: string;
  restaurantId: string;
  restaurantName: string;
  productId: string | null;
  productName: string | null;
  categoryId: string | null;
  categoryName: string | null;
}

export interface CouponLinkedCustomer {
  phone: string;
  name: string | null;
  locales: string[];
  extraUses: number;
  usedCount: number;
  linkedAt: number;
  whatsappOpenedAt: number | null;
  /** Customer id in the active locale when present (for opening WhatsApp from the coupon detail). */
  customerId?: string | null;
  whatsappOptOut?: boolean;
  whatsappOptInAt?: number | null;
}

/** Whether this customer can still use the coupon (spec 28b): active or scheduled, with uses left for their phone. */
export function couponUsableByCustomer(coupon: {
  status: CouponStatus;
  maxUsesPerCustomer: number | null;
  extraUses: number;
  usedCount: number;
}): boolean {
  if (coupon.status !== "active" && coupon.status !== "scheduled") return false;
  return coupon.maxUsesPerCustomer === null || coupon.usedCount < coupon.maxUsesPerCustomer + coupon.extraUses;
}

export interface OfferCouponRecipient {
  customerId: string;
  name: string;
  phone: string;
  whatsappOptOut: boolean;
  whatsappOptInAt: number | null;
  couponId: string;
  code: string;
  kind: CouponKind;
  value: number;
  capCents: number | null;
  scope: CouponScope;
  summary: string;
  endsAt: string | null;
  whatsappOpenedAt: number | null;
  extraUsesAdded: number;
}

export interface OfferCouponResponse {
  recipients: OfferCouponRecipient[];
  remainingGlobalUses: number | null;
}

export interface CouponMessageResponse {
  message: string | null;
  defaultMessage: string;
}

export interface CouponDetail extends CouponListItem {
  /** Locked once the coupon has at least one order (even cancelled). */
  hasOrders: boolean;
  /** True when the coupon can be deleted (never used in any order). */
  canDelete: boolean;
  totalDiscountCents: number;
  totalSalesCents: number;
  targets: CouponTargetDetail[];
  /** Covered locales that have no targets when scope === "items". */
  localesWithoutTargets: CouponLocaleRef[];
  /** Number of linked customers (always present). */
  linkedCustomersCount: number;
  /** Populated only when the caller has `customers.view`; otherwise `null`. */
  linkedCustomers: CouponLinkedCustomer[] | null;
  updatedAt: number;
}

export interface CouponOrderRow {
  id: string;
  number: number;
  restaurantId: string;
  restaurantName: string;
  customerName: string;
  customerPhone: string;
  status: string;
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  createdAt: number;
}

export interface CouponOrdersResponse {
  items: CouponOrderRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CouponOptionProduct {
  id: string;
  name: string;
  categoryId: string;
  categoryName: string;
  priceCents: number;
}

export interface CouponOptionCategory {
  id: string;
  name: string;
  products: CouponOptionProduct[];
}

export interface CouponOptionLocale {
  id: string;
  name: string;
  paused: boolean;
  categories: CouponOptionCategory[];
}

export interface CouponOptionsResponse {
  canSelectAllLocales: boolean;
  canViewCustomers: boolean;
  locales: CouponOptionLocale[];
}

export interface CouponCustomerOption {
  phone: string;
  name: string;
  restaurantId: string;
  restaurantName: string;
}

export interface CouponValidationResponse {
  valid: true;
  code: string;
  summary: string;
  scope: CouponScope;
  discountCents: number;
  eligibleCents: number;
  needsPhone: boolean;
  lines: {
    productId: string;
    eligible: boolean;
    discountCents: number;
  }[];
}
