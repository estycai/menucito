import { normalizeCouponCode, type CartLine } from "@menucito/shared";
import type { StorageLike } from "./cart-store";

const STORAGE_PREFIX = "menucito:coupon:";

export function couponStorageKey(slug: string): string {
  return `${STORAGE_PREFIX}${slug}`;
}

export function readSavedCoupon(storage: StorageLike | null, slug: string): string | null {
  try {
    const raw = storage?.getItem(couponStorageKey(slug));
    const trimmed = raw?.trim();
    return trimmed ? normalizeCouponCode(trimmed) : null;
  } catch {
    return null;
  }
}

export function saveCoupon(storage: StorageLike | null, slug: string, code: string): void {
  try {
    const normalized = normalizeCouponCode(code);
    if (normalized) storage?.setItem(couponStorageKey(slug), normalized);
  } catch {
    // Private browsing or full storage.
  }
}

export function clearSavedCoupon(storage: StorageLike | null, slug: string): void {
  try {
    storage?.removeItem(couponStorageKey(slug));
  } catch {
    // Ignore storage errors.
  }
}

/** Identifies what a coupon was checked against; a different key means the discount must be checked again. */
export function couponCheckKey(lines: readonly CartLine[], phone: string | null): string {
  return JSON.stringify([phone, lines.map((line) => [line.key, line.quantity, line.unitPriceCents])]);
}

/** Reads `?cupon=CODIGO` from the current URL query string (if present). */
export function readCouponFromSearch(search: string): string | null {
  const value = new URLSearchParams(search).get("cupon")?.trim();
  return value ? normalizeCouponCode(value) : null;
}
