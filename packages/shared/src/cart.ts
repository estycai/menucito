import { z } from "zod";
import {
  addonSelectionSchema,
  addonsExtraCents,
  normalizeAddonSelections,
  type AddonSelection,
  type PublicAddon,
  type PublicAddonGroup,
} from "./addons";
import { formatOrderItemName } from "./catalog";
import type { PriceChangeDetail } from "./orders";

/** Most units a single cart line can hold. */
export const MAX_LINE_QUANTITY = 20;
/** Most distinct lines a cart can hold. */
export const MAX_CART_LINES = 30;
/** Max length of a line note (diner's instruction for a product). */
export const LINE_NOTES_MAX_LENGTH = 200;

export const CART_MESSAGES = {
  lineLimit: `Podés pedir hasta ${MAX_LINE_QUANTITY} unidades de cada producto.`,
  cartLimit: `Tu pedido puede tener hasta ${MAX_CART_LINES} productos distintos.`,
  menuChanged: "Actualizamos tu pedido porque el menú cambió.",
} as const;

export interface PricedVariant {
  id: string;
  name: string;
  priceCents: number;
  available: boolean;
}

/** What the price functions need to know about a product. */
export interface PricedProduct {
  /** Base price in ARS cents. */
  priceCents: number;
  /** Visible variants (empty for single-price products). */
  variants: readonly PricedVariant[];
  /** Assigned visible addon group ids in display order (optional for callers without addons). */
  addonGroupIds?: readonly string[];
}

/** One line of the cart: a product, optional variant, selected addons, optional note, and quantity. */
export interface CartLine {
  /** `lineKey` of the product, variant, addons and note; two additions with the same key merge. */
  key: string;
  productId: string;
  variantId: string | null;
  /** Selected addons in sorted `addonId` order. */
  addons: AddonSelection[];
  /** Units, from 1 to `MAX_LINE_QUANTITY`. */
  quantity: number;
  /** Optional customer note for this line. */
  notes: string | null;
  /**
   * Unit price (cents) the diner saw when the line was added or last reconciled. Never trusted
   * for charging, only to notice that the menu price changed.
   */
  unitPriceCents: number;
}

/** Whether a product can currently be ordered (available itself and, if it has variants, at least one available). */
export function isProductAvailable(product: { available: boolean; variants: readonly { available: boolean }[] }): boolean {
  if (!product.available) return false;
  if (product.variants.length === 0) return true;
  return product.variants.some((variant) => variant.available);
}

/** Card price: single price for plain products, or cheapest available variant ("desde $X") when it has variants. */
export function displayPriceCents(product: PricedProduct): { priceCents: number; fromPrice: boolean } {
  if (product.variants.length === 0) return { priceCents: product.priceCents, fromPrice: false };
  const available = product.variants.filter((v) => v.available);
  const pool = available.length > 0 ? available : product.variants;
  return { priceCents: Math.min(...pool.map((v) => v.priceCents)), fromPrice: true };
}

/** Price of one unit: chosen variant price (or base price) plus selected addons. */
export function unitPriceCents(
  product: PricedProduct,
  variantId?: string | null,
  addons: readonly AddonSelection[] = [],
  addonGroups: readonly PublicAddonGroup[] = [],
): number {
  let base = product.priceCents;
  if (product.variants.length > 0 && variantId) {
    const variant = product.variants.find((v) => v.id === variantId);
    if (variant) base = variant.priceCents;
  }
  return base + addonsExtraCents(addonGroups, addons);
}

/** Price of a line: unit price times units. */
export function lineTotalCents(
  product: PricedProduct,
  variantId: string | null | undefined,
  quantity: number,
  addons: readonly AddonSelection[] = [],
  addonGroups: readonly PublicAddonGroup[] = [],
): number {
  return unitPriceCents(product, variantId, addons, addonGroups) * quantity;
}

/** Sum of the lines whose product is in `products`. Lines of unknown products count as zero. */
export function cartTotalCents(
  lines: readonly CartLine[],
  products: ReadonlyMap<string, PricedProduct>,
  addonGroups: readonly PublicAddonGroup[] = [],
): number {
  return lines.reduce((sum, line) => {
    const product = products.get(line.productId);
    return product ? sum + lineTotalCents(product, line.variantId, line.quantity, line.addons, addonGroups) : sum;
  }, 0);
}

/** Total number of units in the cart. */
export function cartItemCount(lines: readonly CartLine[]): number {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}

const normalizeNotes = (notes: string | null | undefined): string | null => {
  const trimmed = notes?.trim() ?? "";
  return trimmed.length > 0 ? trimmed.slice(0, LINE_NOTES_MAX_LENGTH) : null;
};

/**
 * Stable signature of a product, its variant, sorted addons and note. Two identical selections
 * give the same key and merge into one line.
 */
export function lineKey(
  productId: string,
  variantId?: string | null,
  notes?: string | null,
  addons: readonly AddonSelection[] = [],
): string {
  const normalizedAddons = normalizeAddonSelections(addons).map((a) => [a.addonId, a.quantity]);
  return JSON.stringify([productId, variantId ?? null, normalizedAddons, normalizeNotes(notes)]);
}

export type AddToCartResult =
  | { ok: true; lines: CartLine[] }
  | { ok: false; reason: "line-limit" | "cart-limit"; message: string };

/**
 * Adds `quantity` units of a product (with optional variant, addons and note). The same selection
 * merges into the existing line; excess over the limits is refused, not clamped.
 */
export function addToCart(
  lines: readonly CartLine[],
  product: PricedProduct & { id: string },
  options: { variantId?: string | null; addons?: readonly AddonSelection[]; notes?: string | null },
  quantity: number,
  addonGroups: readonly PublicAddonGroup[] = [],
): AddToCartResult {
  const units = Math.max(1, Math.floor(quantity));
  const variantId = options.variantId ?? null;
  const addons = normalizeAddonSelections(options.addons);
  const notes = normalizeNotes(options.notes);
  const key = lineKey(product.id, variantId, notes, addons);
  const existing = lines.find((line) => line.key === key);

  if (existing) {
    if (existing.quantity + units > MAX_LINE_QUANTITY) {
      return { ok: false, reason: "line-limit", message: CART_MESSAGES.lineLimit };
    }
    return {
      ok: true,
      lines: lines.map((line) => (line === existing ? { ...line, quantity: line.quantity + units } : line)),
    };
  }

  if (units > MAX_LINE_QUANTITY) return { ok: false, reason: "line-limit", message: CART_MESSAGES.lineLimit };
  if (lines.length >= MAX_CART_LINES) return { ok: false, reason: "cart-limit", message: CART_MESSAGES.cartLimit };
  const newLine: CartLine = {
    key,
    productId: product.id,
    variantId,
    addons,
    quantity: units,
    notes,
    unitPriceCents: unitPriceCents(product, variantId, addons, addonGroups),
  };
  return { ok: true, lines: [...lines, newLine] };
}

/** Sets the units of a line, clamped to `0..MAX_LINE_QUANTITY`; zero removes the line. */
export function setLineQuantity(lines: readonly CartLine[], key: string, quantity: number): CartLine[] {
  const units = Math.min(MAX_LINE_QUANTITY, Math.max(0, Math.floor(quantity)));
  return lines.flatMap((line) => {
    if (line.key !== key) return [line];
    return units === 0 ? [] : [{ ...line, quantity: units }];
  });
}

export function removeLine(lines: readonly CartLine[], key: string): CartLine[] {
  return lines.filter((line) => line.key !== key);
}

/** A product as the current menu describes it, for reconciling a stored cart. */
export interface MenuProduct extends PricedProduct {
  id: string;
  name?: string;
  available: boolean;
}

const sameAddons = (a: readonly AddonSelection[], b: readonly AddonSelection[]) =>
  a.length === b.length && a.every((item, i) => item.addonId === b[i]?.addonId && item.quantity === b[i]?.quantity);

/**
 * Brings a stored cart in line with the current menu: lines of products or variants that no longer
 * exist or are sold out are dropped; removed/sold-out addons are dropped; if a required addon group
 * becomes unsatisfied the line is dropped; lines that now share a key merge; and `unitPriceCents` is
 * refreshed. Returns `changes` describing each adjustment.
 */
export function reconcileCart(
  lines: readonly CartLine[],
  products: ReadonlyMap<string, MenuProduct>,
  addonGroups: readonly PublicAddonGroup[] = [],
): { lines: CartLine[]; changed: boolean; changes: PriceChangeDetail[] } {
  let changed = false;
  const changes: PriceChangeDetail[] = [];
  const merged = new Map<string, CartLine>();
  const groupsById = new Map(addonGroups.map((g) => [g.id, g]));

  for (const line of lines) {
    const product = products.get(line.productId);
    if (!product) {
      changed = true;
      changes.push({
        productId: line.productId,
        variantId: line.variantId,
        kind: "removed",
        name: "Producto",
      });
      continue;
    }
    const productName = product.name ?? "Producto";
    if (!product.available) {
      changed = true;
      changes.push({
        productId: product.id,
        variantId: line.variantId,
        kind: "unavailable",
        name: productName,
      });
      continue;
    }

    let variantName: string | null = null;
    if (product.variants.length > 0) {
      const variant = line.variantId ? product.variants.find((v) => v.id === line.variantId) : undefined;
      if (!variant) {
        changed = true;
        changes.push({
          productId: product.id,
          variantId: line.variantId,
          kind: "removed",
          name: productName,
        });
        continue;
      }
      if (!variant.available) {
        changed = true;
        changes.push({
          productId: product.id,
          variantId: variant.id,
          kind: "unavailable",
          name: formatOrderItemName(productName, variant.name),
        });
        continue;
      }
      variantName = variant.name;
    } else if (line.variantId !== null) {
      changed = true;
      changes.push({
        productId: product.id,
        variantId: line.variantId,
        kind: "removed",
        name: productName,
      });
      continue;
    }

    // Reconcile addons against groups currently assigned to the product.
    const assignedGroups = (product.addonGroupIds ?? [])
      .map((gid) => groupsById.get(gid))
      .filter((g): g is PublicAddonGroup => g !== undefined);
    const allowedAddons = new Map<string, { addon: PublicAddon; group: PublicAddonGroup }>();
    for (const group of assignedGroups) {
      for (const addon of group.addons) {
        allowedAddons.set(addon.id, { addon, group });
      }
    }

    const nextAddons: AddonSelection[] = [];
    const groupTotals = new Map<string, number>();
    for (const sel of normalizeAddonSelections(line.addons ?? [])) {
      const entry = allowedAddons.get(sel.addonId);
      if (!entry) {
        changed = true;
        changes.push({
          productId: product.id,
          variantId: line.variantId,
          addonId: sel.addonId,
          kind: "removed",
          name: "Adicional",
        });
        continue;
      }
      if (!entry.addon.available) {
        changed = true;
        changes.push({
          productId: product.id,
          variantId: line.variantId,
          addonId: entry.addon.id,
          kind: "unavailable",
          name: entry.addon.name,
        });
        continue;
      }
      const usedInGroup = groupTotals.get(entry.group.id) ?? 0;
      const roomInGroup = Math.max(0, entry.group.maxQty - usedInGroup);
      const clampedQty = Math.min(sel.quantity, entry.addon.maxQty, roomInGroup);
      if (clampedQty <= 0) {
        changed = true;
        continue;
      }
      if (clampedQty !== sel.quantity) changed = true;
      groupTotals.set(entry.group.id, usedInGroup + clampedQty);
      nextAddons.push({ addonId: entry.addon.id, quantity: clampedQty });
    }

    // Check required groups: if any required group is unsatisfied, drop the line.
    const unsatisfiedRequired = assignedGroups.find((g) => g.required && (groupTotals.get(g.id) ?? 0) < g.minQty);
    if (unsatisfiedRequired) {
      changed = true;
      changes.push({
        productId: product.id,
        variantId: line.variantId,
        kind: "unavailable",
        name: formatOrderItemName(productName, variantName),
      });
      continue;
    }

    const normalizedNextAddons = normalizeAddonSelections(nextAddons);
    const notes = normalizeNotes(line.notes);
    const key = lineKey(product.id, line.variantId, notes, normalizedNextAddons);
    const unit = unitPriceCents(product, line.variantId, normalizedNextAddons, assignedGroups);
    const lineAddonsChanged = !sameAddons(normalizedNextAddons, normalizeAddonSelections(line.addons ?? []));
    if (unit !== line.unitPriceCents) {
      changed = true;
      changes.push({
        productId: product.id,
        variantId: line.variantId,
        kind: "price",
        name: formatOrderItemName(productName, variantName),
        oldPriceCents: line.unitPriceCents,
        newPriceCents: unit,
      });
    } else if (lineAddonsChanged || key !== line.key || notes !== line.notes) {
      changed = true;
    }

    const existing = merged.get(key);
    if (existing) {
      changed = true;
      merged.set(key, { ...existing, quantity: Math.min(MAX_LINE_QUANTITY, existing.quantity + line.quantity) });
    } else if (merged.size < MAX_CART_LINES) {
      merged.set(key, {
        key,
        productId: product.id,
        variantId: line.variantId,
        addons: normalizedNextAddons,
        quantity: line.quantity,
        notes,
        unitPriceCents: unit,
      });
    } else {
      changed = true;
    }
  }

  return { lines: [...merged.values()], changed, changes };
}

const cartLineSchema = z.object({
  key: z.string().min(1),
  productId: z.string().min(1),
  variantId: z.string().min(1).nullable().default(null),
  addons: z.array(addonSelectionSchema).optional().default([]),
  quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
  notes: z.string().max(LINE_NOTES_MAX_LENGTH).nullable().optional().default(null),
  unitPriceCents: z.number().int().min(0),
});

/** Reads lines from untrusted storage: anything that is not a valid line is dropped, never thrown. */
export function parseStoredLines(value: unknown): CartLine[] {
  if (!Array.isArray(value)) return [];
  const lines: CartLine[] = [];
  for (const item of value) {
    const parsed = cartLineSchema.safeParse(item);
    if (parsed.success && lines.length < MAX_CART_LINES) lines.push(parsed.data);
  }
  return lines;
}
