import { describe, expect, it } from "vitest";
import type { CartLine } from "@menucito/shared";
import { clearSavedCoupon, couponCheckKey, readCouponFromSearch, readSavedCoupon, saveCoupon } from "./coupon-store";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (key) => {
      data.delete(key);
    },
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe("coupon-store", () => {
  it("saves, normalizes, reads and clears per-locale coupon codes", () => {
    const storage = memoryStorage();
    saveCoupon(storage, "lo-de-marta", "  promo-20 ");
    expect(readSavedCoupon(storage, "lo-de-marta")).toBe("PROMO-20");
    expect(readSavedCoupon(storage, "otro-local")).toBeNull();
    clearSavedCoupon(storage, "lo-de-marta");
    expect(readSavedCoupon(storage, "lo-de-marta")).toBeNull();
  });

  it("extracts and normalizes ?cupon= from URL search", () => {
    expect(readCouponFromSearch("?cupon=hola-10")).toBe("HOLA-10");
    expect(readCouponFromSearch("?foo=bar")).toBeNull();
  });
});

describe("couponCheckKey", () => {
  const line: CartLine = { key: "p1", productId: "p1", variantId: null, addons: [], quantity: 1, notes: null, unitPriceCents: 1000 };

  it("changes with quantity, price and phone, and only with them", () => {
    const base = couponCheckKey([line], null);
    expect(couponCheckKey([{ ...line }], null)).toBe(base);
    expect(couponCheckKey([{ ...line, quantity: 2 }], null)).not.toBe(base);
    expect(couponCheckKey([{ ...line, unitPriceCents: 900 }], null)).not.toBe(base);
    expect(couponCheckKey([line], "5491144441111")).not.toBe(base);
  });
});
