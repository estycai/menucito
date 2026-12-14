import { describe, expect, it } from "vitest";
import {
  CART_MESSAGES,
  MAX_CART_LINES,
  MAX_LINE_QUANTITY,
  addToCart,
  cartItemCount,
  cartTotalCents,
  displayPriceCents,
  isProductAvailable,
  lineKey,
  lineTotalCents,
  parseStoredLines,
  reconcileCart,
  removeLine,
  setLineQuantity,
  unitPriceCents,
  type CartLine,
  type MenuProduct,
} from "./cart";

const SIMPLE = { id: "v-simple", name: "Simple", priceCents: 1_009_900, available: true };
const DOBLE = { id: "v-doble", name: "Doble", priceCents: 1_379_900, available: true };
const TRIPLE_OUT = { id: "v-triple", name: "Triple", priceCents: 1_650_000, available: false };

const burger: MenuProduct = {
  id: "p1",
  name: "CHEESE CO",
  priceCents: 1_009_900,
  available: true,
  variants: [SIMPLE, DOBLE, TRIPLE_OUT],
};

const fries: MenuProduct = {
  id: "p2",
  name: "Papas",
  priceCents: 500_000,
  available: true,
  variants: [],
};

describe("cart pricing and availability with variants", () => {
  it("prices plain products by priceCents and variant products by selected variant", () => {
    expect(unitPriceCents(fries)).toBe(500_000);
    expect(unitPriceCents(burger, SIMPLE.id)).toBe(1_009_900);
    expect(unitPriceCents(burger, DOBLE.id)).toBe(1_379_900);
    expect(lineTotalCents(burger, DOBLE.id, 2)).toBe(2_759_800);
  });

  it("displays 'desde' cheapest available variant price for products with variants", () => {
    expect(displayPriceCents(fries)).toEqual({ priceCents: 500_000, fromPrice: false });
    expect(displayPriceCents(burger)).toEqual({ priceCents: 1_009_900, fromPrice: true });
    expect(
      displayPriceCents({
        priceCents: 1_009_900,
        variants: [{ ...SIMPLE, available: false }, DOBLE],
      }),
    ).toEqual({ priceCents: 1_379_900, fromPrice: true });
  });

  it("marks product unavailable when all variants are sold out", () => {
    expect(isProductAvailable(burger)).toBe(true);
    expect(isProductAvailable({ available: false, variants: [SIMPLE] })).toBe(false);
    expect(isProductAvailable({ available: true, variants: [{ ...SIMPLE, available: false }, TRIPLE_OUT] })).toBe(false);
  });
});

describe("lineKey and addToCart", () => {
  it("merges identical product + variant + note and keeps different variants or notes apart", () => {
    const r1 = addToCart([], burger, { variantId: DOBLE.id }, 1);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;

    const r2 = addToCart(r1.lines, burger, { variantId: DOBLE.id, notes: "   " }, 2);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.lines).toHaveLength(1);
    expect(r2.lines[0]!.quantity).toBe(3);

    const r3 = addToCart(r2.lines, burger, { variantId: SIMPLE.id }, 1);
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.lines).toHaveLength(2);

    const r4 = addToCart(r3.lines, burger, { variantId: DOBLE.id, notes: "Sin sal" }, 1);
    expect(r4.ok).toBe(true);
    if (!r4.ok) return;
    expect(r4.lines).toHaveLength(3);
    expect(cartItemCount(r4.lines)).toBe(5);
    expect(cartTotalCents(r4.lines, new Map([[burger.id, burger]]))).toBe(3 * DOBLE.priceCents + SIMPLE.priceCents + DOBLE.priceCents);
  });

  it("enforces line quantity and cart line limits", () => {
    const tooMany = addToCart([], fries, {}, MAX_LINE_QUANTITY + 1);
    expect(tooMany).toEqual({ ok: false, reason: "line-limit", message: CART_MESSAGES.lineLimit });

    let lines: CartLine[] = [];
    for (let i = 0; i < MAX_CART_LINES; i++) {
      const res = addToCart(lines, { ...fries, id: `p-${i}` }, {}, 1);
      if (res.ok) lines = res.lines;
    }
    const over = addToCart(lines, { ...fries, id: "p-over" }, {}, 1);
    expect(over).toEqual({ ok: false, reason: "cart-limit", message: CART_MESSAGES.cartLimit });
  });

  it("updates and removes lines", () => {
    const r1 = addToCart([], fries, {}, 2);
    if (!r1.ok) throw new Error();
    const key = lineKey(fries.id);
    expect(setLineQuantity(r1.lines, key, 5)[0]?.quantity).toBe(5);
    expect(setLineQuantity(r1.lines, key, 0)).toEqual([]);
    expect(removeLine(r1.lines, key)).toEqual([]);
  });
});

describe("reconcileCart", () => {
  it("drops removed or sold-out variants and reports price changes", () => {
    const r1 = addToCart([], burger, { variantId: SIMPLE.id }, 1);
    if (!r1.ok) throw new Error();
    const r2 = addToCart(r1.lines, burger, { variantId: DOBLE.id }, 1);
    if (!r2.ok) throw new Error();

    const updatedBurger: MenuProduct = {
      ...burger,
      variants: [
        { ...SIMPLE, available: false },
        { ...DOBLE, priceCents: 1_450_000 },
      ],
    };

    const result = reconcileCart(r2.lines, new Map([[burger.id, updatedBurger]]));
    expect(result.changed).toBe(true);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]?.variantId).toBe(DOBLE.id);
    expect(result.lines[0]?.unitPriceCents).toBe(1_450_000);
    expect(result.changes).toEqual([
      { productId: burger.id, variantId: SIMPLE.id, kind: "unavailable", name: "CHEESE CO · Simple" },
      {
        productId: burger.id,
        variantId: DOBLE.id,
        kind: "price",
        name: "CHEESE CO · Doble",
        oldPriceCents: 1_379_900,
        newPriceCents: 1_450_000,
      },
    ]);
  });

  it("drops lines whose variant no longer exists", () => {
    const r1 = addToCart([], burger, { variantId: "v-gone" }, 1);
    if (!r1.ok) throw new Error();
    const result = reconcileCart(r1.lines, new Map([[burger.id, burger]]));
    expect(result.changed).toBe(true);
    expect(result.lines).toEqual([]);
    expect(result.changes[0]?.kind).toBe("removed");
  });

  it("parses valid stored lines and drops malformed ones", () => {
    const valid: CartLine = {
      key: lineKey("p1", "v1"),
      productId: "p1",
      variantId: "v1",
      addons: [],
      quantity: 2,
      notes: null,
      unitPriceCents: 100_000,
    };
    expect(parseStoredLines([valid, { bad: true }, null])).toEqual([valid]);
    expect(parseStoredLines("not-an-array")).toEqual([]);
  });
});
