import { z } from "zod";
import { ADDON_GROUPS_MAX_PER_PRODUCT, PRICE_MAX_CENTS } from "./catalog";

export const ADDON_GROUP_TITLE_MAX_LENGTH = 40;
export const ADDON_NAME_MAX_LENGTH = 40;
export const ADDON_MAX_QTY_MIN = 1;
export const ADDON_MAX_QTY_MAX = 20;
export const ADDON_GROUPS_MAX_PER_RESTAURANT = 30;
export const ADDONS_MAX_PER_GROUP = 30;

export const ADDONS_MESSAGES = {
  groupTitleRequired: "Ingresá el título del grupo",
  groupTitleTooLong: `El título puede tener hasta ${ADDON_GROUP_TITLE_MAX_LENGTH} caracteres`,
  groupTitleTaken: "Ya tenés un grupo de adicionales con ese título",
  groupsTooMany: `Podés crear hasta ${ADDON_GROUPS_MAX_PER_RESTAURANT} grupos de adicionales por local`,
  productGroupsTooMany: `Podés asignar hasta ${ADDON_GROUPS_MAX_PER_PRODUCT} grupos por producto`,
  addonNameRequired: "Ingresá el nombre del adicional",
  addonNameTooLong: `El nombre puede tener hasta ${ADDON_NAME_MAX_LENGTH} caracteres`,
  addonNameTaken: "Ya hay un adicional con ese nombre en este grupo",
  addonPriceInvalid: "Precio inválido. Usá $0 o más (hasta $999.999,99).",
  addonCostInvalid: "Costo inválido. Usá $0 o más (hasta $999.999,99).",
  addonMaxQtyInvalid: `Usá un número entero entre ${ADDON_MAX_QTY_MIN} y ${ADDON_MAX_QTY_MAX}`,
  addonsTooMany: `Podés cargar hasta ${ADDONS_MAX_PER_GROUP} adicionales por grupo`,
  minQtyInvalid: "La selección mínima debe ser al menos 1",
  minAboveMax: "La selección mínima no puede superar la selección máxima",
  maxQtyInvalid: "La selección máxima debe ser al menos 1",
  maxAboveAddonsSum: "La selección máxima no puede superar la suma de las selecciones máximas de los adicionales visibles",
} as const;

export const addonNameKey = (name: string) => name.trim().toLowerCase();
export const addonGroupTitleKey = (title: string) => title.trim().toLowerCase();

export const addonInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z
    .string()
    .trim()
    .min(1, ADDONS_MESSAGES.addonNameRequired)
    .max(ADDON_NAME_MAX_LENGTH, ADDONS_MESSAGES.addonNameTooLong),
  priceCents: z
    .number(ADDONS_MESSAGES.addonPriceInvalid)
    .int(ADDONS_MESSAGES.addonPriceInvalid)
    .min(0, ADDONS_MESSAGES.addonPriceInvalid)
    .max(PRICE_MAX_CENTS, ADDONS_MESSAGES.addonPriceInvalid),
  costCents: z
    .number(ADDONS_MESSAGES.addonCostInvalid)
    .int(ADDONS_MESSAGES.addonCostInvalid)
    .min(0, ADDONS_MESSAGES.addonCostInvalid)
    .max(PRICE_MAX_CENTS, ADDONS_MESSAGES.addonCostInvalid)
    .nullable()
    .optional()
    .default(null),
  maxQty: z
    .number(ADDONS_MESSAGES.addonMaxQtyInvalid)
    .int(ADDONS_MESSAGES.addonMaxQtyInvalid)
    .min(ADDON_MAX_QTY_MIN, ADDONS_MESSAGES.addonMaxQtyInvalid)
    .max(ADDON_MAX_QTY_MAX, ADDONS_MESSAGES.addonMaxQtyInvalid)
    .default(1),
  visible: z.boolean().default(true),
  available: z.boolean().default(true),
});

export type AddonInput = z.infer<typeof addonInputSchema>;

/** Body of `POST /api/addon-groups` and `PUT /api/addon-groups/:id`. */
export const addonGroupInputSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, ADDONS_MESSAGES.groupTitleRequired)
      .max(ADDON_GROUP_TITLE_MAX_LENGTH, ADDONS_MESSAGES.groupTitleTooLong),
    required: z.boolean().default(false),
    minQty: z.number().int().min(0).default(0),
    maxQty: z.number(ADDONS_MESSAGES.maxQtyInvalid).int(ADDONS_MESSAGES.maxQtyInvalid).min(1, ADDONS_MESSAGES.maxQtyInvalid),
    visible: z.boolean().default(true),
    addons: z.array(addonInputSchema).max(ADDONS_MAX_PER_GROUP, ADDONS_MESSAGES.addonsTooMany).default([]),
    productIds: z
      .array(z.string().min(1))
      .default([])
      .transform((ids) => [...new Set(ids)]),
  })
  .transform((value) => ({
    ...value,
    minQty: value.required ? value.minQty : 0,
  }))
  .superRefine((value, ctx) => {
    if (value.required && value.minQty < 1) {
      ctx.addIssue({ code: "custom", message: ADDONS_MESSAGES.minQtyInvalid, path: ["minQty"] });
    }
    if (value.minQty > value.maxQty) {
      ctx.addIssue({ code: "custom", message: ADDONS_MESSAGES.minAboveMax, path: ["minQty"] });
    }

    const seen = new Set<string>();
    let visibleMaxSum = 0;
    value.addons.forEach((addon, index) => {
      const key = addonNameKey(addon.name);
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          message: ADDONS_MESSAGES.addonNameTaken,
          path: ["addons", index, "name"],
        });
      }
      seen.add(key);
      if (addon.visible) visibleMaxSum += addon.maxQty;
    });

    if (visibleMaxSum > 0 && value.maxQty > visibleMaxSum) {
      ctx.addIssue({
        code: "custom",
        message: ADDONS_MESSAGES.maxAboveAddonsSum,
        path: ["maxQty"],
      });
    }
  });

export type AddonGroupInput = z.infer<typeof addonGroupInputSchema>;
export type AddonGroupRequest = z.input<typeof addonGroupInputSchema>;

/** Body of `PATCH /api/addon-groups/:id/visible`. */
export const toggleAddonGroupVisibleSchema = z.object({
  visible: z.boolean(),
});

/** Body of `PUT /api/addon-groups/order`: required block first, optional block second. */
export const reorderAddonGroupsSchema = z
  .object({
    required: z.array(z.string().min(1)),
    optional: z.array(z.string().min(1)),
  })
  .refine(
    (value) => new Set([...value.required, ...value.optional]).size === value.required.length + value.optional.length,
    "ids must be unique",
  );

export type ReorderAddonGroupsInput = z.infer<typeof reorderAddonGroupsSchema>;

/** Admin representation of an addon item. */
export interface Addon {
  id: string;
  name: string;
  priceCents: number;
  costCents: number | null;
  maxQty: number;
  visible: boolean;
  available: boolean;
  position: number;
}

/** Admin representation of an addon group with its items and assigned product ids. */
export interface AddonGroup {
  id: string;
  title: string;
  required: boolean;
  minQty: number;
  maxQty: number;
  visible: boolean;
  position: number;
  addons: Addon[];
  productIds: string[];
  createdAt: string;
  updatedAt: string;
}

/** Public representation of a visible addon (no costCents). */
export interface PublicAddon {
  id: string;
  name: string;
  priceCents: number;
  maxQty: number;
  available: boolean;
}

/** Public representation of a visible addon group (at least one visible & available addon). */
export interface PublicAddonGroup {
  id: string;
  title: string;
  required: boolean;
  minQty: number;
  maxQty: number;
  addons: PublicAddon[];
}

/** One selected addon and its quantity on a cart line or order item. */
export interface AddonSelection {
  addonId: string;
  quantity: number;
}

export const addonSelectionSchema = z.object({
  addonId: z.string().min(1),
  quantity: z.number().int().min(1).max(ADDON_MAX_QTY_MAX),
});

/** Drops zero/negative entries, merges duplicate addonIds, and sorts by addonId for stable keys. */
export function normalizeAddonSelections(selections: readonly AddonSelection[] = []): AddonSelection[] {
  const byId = new Map<string, number>();
  for (const sel of selections) {
    if (!sel.addonId || !Number.isFinite(sel.quantity)) continue;
    const qty = Math.floor(sel.quantity);
    if (qty <= 0) continue;
    byId.set(sel.addonId, (byId.get(sel.addonId) ?? 0) + qty);
  }
  return [...byId.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([addonId, quantity]) => ({ addonId, quantity }));
}

/** Extra price in cents contributed by the selected addons for one unit of a product. */
export function addonsExtraCents(
  groups: readonly PublicAddonGroup[],
  selections: readonly AddonSelection[] = [],
): number {
  if (selections.length === 0) return 0;
  const priceById = new Map<string, number>();
  for (const group of groups) {
    for (const addon of group.addons) {
      priceById.set(addon.id, addon.priceCents);
    }
  }
  let sum = 0;
  for (const sel of selections) {
    const price = priceById.get(sel.addonId);
    if (price !== undefined && sel.quantity > 0) sum += price * sel.quantity;
  }
  return sum;
}

export type AddonValidationResult =
  | { ok: true }
  | { ok: false; groupId: string; groupTitle: string; minQty: number; message: string };

/**
 * Validates that every required group assigned to the product meets its minimum, no group exceeds
 * its maximum, and no addon exceeds its own maxQty. Returns the first failing group for UI highlight.
 */
export function validateAddonSelections(
  groups: readonly PublicAddonGroup[],
  selections: readonly AddonSelection[],
): AddonValidationResult {
  const qtyByAddon = new Map<string, number>();
  for (const sel of normalizeAddonSelections(selections)) {
    qtyByAddon.set(sel.addonId, sel.quantity);
  }

  for (const group of groups) {
    let total = 0;
    for (const addon of group.addons) {
      const qty = qtyByAddon.get(addon.id) ?? 0;
      if (qty > 0) {
        if (!addon.available) {
          return {
            ok: false,
            groupId: group.id,
            groupTitle: group.title,
            minQty: group.minQty,
            message: `${addon.name} no está disponible`,
          };
        }
        if (qty > addon.maxQty) {
          return {
            ok: false,
            groupId: group.id,
            groupTitle: group.title,
            minQty: group.minQty,
            message: `Podés elegir hasta ${addon.maxQty} de ${addon.name}`,
          };
        }
        total += qty;
      }
    }
    if (group.required && total < group.minQty) {
      return {
        ok: false,
        groupId: group.id,
        groupTitle: group.title,
        minQty: group.minQty,
        message: `Elegí al menos ${group.minQty}`,
      };
    }
    if (total > group.maxQty) {
      return {
        ok: false,
        groupId: group.id,
        groupTitle: group.title,
        minQty: group.minQty,
        message: `Elegí hasta ${group.maxQty} opciones en ${group.title}`,
      };
    }
  }

  return { ok: true };
}
