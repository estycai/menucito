import { isManualDelivery, orderDeliverySchema, type GeocodedOrderDelivery, type OrderDelivery } from "@menucito/shared";
import type { StorageLike } from "./cart-store";

/** Bump when the stored shape changes; an unknown version is treated as no saved address. */
export const ADDRESS_STORAGE_VERSION = 1;

/** Stored per device, not per restaurant: a diner's address works across every zones store. */
export const ADDRESS_STORAGE_KEY = "salecomanda:address";

/**
 * Reads the remembered geocoded address. Missing, corrupt, foreign-version, blocked storage, or an
 * address without valid coordinates all return `null`.
 */
export function readAddress(storage: StorageLike | null): GeocodedOrderDelivery | null {
  try {
    const raw = storage?.getItem(ADDRESS_STORAGE_KEY);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object" || (data as { v?: unknown }).v !== ADDRESS_STORAGE_VERSION) return null;
    const parsed = orderDeliverySchema.safeParse((data as { address?: unknown }).address);
    if (!parsed.success || isManualDelivery(parsed.data)) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

/**
 * Saves a geocoded address to storage. Manual addresses (without coordinates) are never saved.
 * Storage failures (quota, private mode) are ignored silently.
 */
export function writeAddress(storage: StorageLike | null, address: OrderDelivery): void {
  if (isManualDelivery(address)) return;
  if (!Number.isFinite(address.lat) || !Number.isFinite(address.lng)) return;
  try {
    storage?.setItem(ADDRESS_STORAGE_KEY, JSON.stringify({ v: ADDRESS_STORAGE_VERSION, address }));
  } catch {
    // Storage is full or blocked: keep working without persisting.
  }
}
