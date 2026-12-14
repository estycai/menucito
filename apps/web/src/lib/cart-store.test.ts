import { describe, expect, it, vi } from "vitest";
import type { MenuProduct } from "@menucito/shared";
import {
  CART_STORAGE_VERSION,
  cartStorageKey,
  createCartStore,
  readLines,
  writeLines,
  type StorageLike,
} from "./cart-store";

const simple = { id: "v-simple", name: "Simple", priceCents: 900_000, available: true };
const doble = { id: "v-doble", name: "Doble", priceCents: 1_200_000, available: true };
const burger: MenuProduct = { id: "p1", name: "Burger", priceCents: 900_000, available: true, variants: [simple, doble] };
const drink: MenuProduct = { id: "p2", name: "Coca", priceCents: 350_000, available: true, variants: [] };

function fakeStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
}

const stored = (slug: string, lines: unknown, v: number = CART_STORAGE_VERSION) =>
  ({ [cartStorageKey(slug)]: JSON.stringify({ v, lines }) }) as Record<string, string>;

describe("readLines and writeLines", () => {
  it("round-trips the cart under a key per restaurant", () => {
    const storage = fakeStorage();
    const line = { key: "k", productId: "p1", variantId: "v-simple", addons: [], quantity: 2, notes: null, unitPriceCents: 10 };
    writeLines(storage, "lo-de-marta", [line]);
    expect(Object.keys(storage.data)).toEqual(["menucito:cart:lo-de-marta"]);
    expect(readLines(storage, "lo-de-marta")).toEqual([line]);
    expect(readLines(storage, "otro-local")).toEqual([]);
  });

  it.each([
    ["missing", {}],
    ["not json", { "menucito:cart:a": "{nope" }],
    ["a foreign version", stored("a", [{ key: "k", productId: "p", variantId: null, quantity: 1, notes: null, unitPriceCents: 1 }], 99)],
    ["no lines", { "menucito:cart:a": JSON.stringify({ v: CART_STORAGE_VERSION }) }],
    ["a bare list", { "menucito:cart:a": "[]" }],
    ["null", { "menucito:cart:a": "null" }],
  ])("gives an empty cart for %s storage", (_name, data) => {
    expect(readLines(fakeStorage(data), "a")).toEqual([]);
  });

  it("works without storage and when storage throws", () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readLines(null, "a")).toEqual([]);
    expect(readLines(broken, "a")).toEqual([]);
    expect(() => writeLines(null, "a", [])).not.toThrow();
    expect(() => writeLines(broken, "a", [])).not.toThrow();
  });
});

describe("cart store", () => {
  it("starts empty and not ready until it loads", () => {
    const store = createCartStore("a", fakeStorage(stored("a", [])));
    expect(store.getState()).toEqual({ ready: false, lines: [], notice: false, changes: [] });
    store.load();
    expect(store.getState().ready).toBe(true);
  });

  it("adds, merges, changes quantity and removes, persisting and notifying every time", () => {
    const storage = fakeStorage();
    const store = createCartStore("a", storage);
    const listener = vi.fn();
    store.subscribe(listener);

    expect(store.add(burger, { variantId: doble.id }, 1).ok).toBe(true);
    expect(store.add(burger, { variantId: doble.id }, 1).ok).toBe(true);
    expect(store.add(burger, { variantId: simple.id }, 1).ok).toBe(true);
    expect(store.getState().lines.map((line) => line.quantity)).toEqual([2, 1]);

    const key = store.getState().lines[0]?.key ?? "";
    store.setQuantity(key, 5);
    expect(store.getState().lines[0]?.quantity).toBe(5);
    store.setQuantity(key, 0);
    expect(store.getState().lines).toHaveLength(1);

    store.remove(store.getState().lines[0]?.key ?? "");
    expect(store.getState().lines).toEqual([]);
    expect(listener).toHaveBeenCalled();
    expect(readLines(storage, "a")).toEqual([]);
  });

  it("persists the cart so a new store of the same restaurant restores it", () => {
    const storage = fakeStorage();
    createCartStore("a", storage).add(drink, {}, 3);
    const restored = createCartStore("a", storage);
    restored.load();
    expect(restored.getState().lines[0]).toMatchObject({ productId: "p2", quantity: 3 });
  });

  it("refuses beyond the line limit without changing the cart", () => {
    const store = createCartStore("a", fakeStorage());
    store.add(drink, {}, 20);
    const result = store.add(drink, {}, 1);
    expect(result.ok).toBe(false);
    expect(store.getState().lines[0]?.quantity).toBe(20);
  });

  it("stops notifying after unsubscribe", () => {
    const store = createCartStore("a", fakeStorage());
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();
    store.add(drink, {}, 1);
    expect(listener).not.toHaveBeenCalled();
  });

  it("works in memory when storage is not available", () => {
    const store = createCartStore("a", null);
    expect(store.add(drink, {}, 2).ok).toBe(true);
    expect(store.getState().lines[0]?.quantity).toBe(2);
  });
});

describe("reconcile with variants", () => {
  const seeded = () => {
    const storage = fakeStorage();
    const first = createCartStore("a", storage);
    first.add(burger, { variantId: doble.id }, 1);
    first.add(drink, {}, 2);
    return storage;
  };

  it("keeps an unchanged cart and shows no notice", () => {
    const store = createCartStore("a", seeded());
    store.reconcile([burger, drink]);
    expect(store.getState().lines).toHaveLength(2);
    expect(store.getState().notice).toBe(false);
  });

  it("drops a sold out or removed variant, saves the result and shows the notice once", () => {
    const storage = seeded();
    const store = createCartStore("a", storage);
    store.reconcile([{ ...burger, variants: [simple, { ...doble, available: false }] }, drink]);
    expect(store.getState().lines.map((line) => line.productId)).toEqual(["p2"]);
    expect(store.getState().notice).toBe(true);
    expect(store.getState().changes[0]).toMatchObject({ kind: "unavailable", variantId: doble.id });
    expect(readLines(storage, "a")).toHaveLength(1);

    store.dismissNotice();
    store.reconcile([{ ...burger, variants: [simple, { ...doble, available: false }] }, drink]);
    expect(store.getState().notice).toBe(false);
  });

  it("updates unitPriceCents when variant or product price changes", () => {
    const store = createCartStore("a", seeded());
    store.reconcile([
      { ...burger, variants: [simple, { ...doble, priceCents: 1_350_000 }] },
      { ...drink, priceCents: 400_000 },
    ]);
    const [first, second] = store.getState().lines;
    expect(first?.unitPriceCents).toBe(1_350_000);
    expect(second?.unitPriceCents).toBe(400_000);
    expect(store.getState().notice).toBe(true);
  });

  it("adapts to the menu when another tab changes the stored cart", () => {
    const storage = seeded();
    const store = createCartStore("a", storage);
    store.reconcile([burger, drink]);
    storage.data[cartStorageKey("a")] = JSON.stringify({
      v: CART_STORAGE_VERSION,
      lines: [{ key: "ghost", productId: "gone", variantId: null, quantity: 1, notes: null, unitPriceCents: 1 }],
    });
    store.sync();
    expect(store.getState().lines).toEqual([]);
  });

  it("clears the cart in memory and storage", () => {
    const storage = seeded();
    const store = createCartStore("a", storage);
    store.load();
    expect(store.getState().lines).toHaveLength(2);
    store.clear();
    expect(store.getState().lines).toEqual([]);
    expect(readLines(storage, "a")).toEqual([]);
  });
});
