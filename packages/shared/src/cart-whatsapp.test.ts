import { describe, expect, it } from "vitest";
import type { PublicAddonGroup } from "./addons";
import type { CartLine, MenuProduct } from "./cart";
import { cartWhatsappText } from "./cart-whatsapp";

const products = new Map<string, MenuProduct & { name: string }>([
  [
    "p1",
    {
      id: "p1",
      name: "Burger",
      priceCents: 500_000,
      available: true,
      variants: [{ id: "v1", name: "Doble", priceCents: 700_000, available: true }],
      addonGroupIds: ["g1"],
    },
  ],
  ["p2", { id: "p2", name: "Papas", priceCents: 200_000, available: true, variants: [] }],
]);
const groups: PublicAddonGroup[] = [
  {
    id: "g1",
    title: "Extras",
    required: false,
    minQty: 0,
    maxQty: 3,
    addons: [{ id: "a1", name: "Cheddar", priceCents: 50_000, maxQty: 3, available: true }],
  },
];
const line = (overrides: Partial<CartLine>): CartLine =>
  ({ key: "k", productId: "p2", variantId: null, addons: [], quantity: 1, notes: null, ...overrides }) as CartLine;

describe("cartWhatsappText", () => {
  it("lists every line with variant, addons, note and the total", () => {
    const text = cartWhatsappText(
      "Lo de Marta",
      [
        line({ productId: "p1", variantId: "v1", addons: [{ addonId: "a1", quantity: 2 }], quantity: 2, notes: "sin cebolla" }),
        line({ productId: "p2" }),
      ],
      products,
      groups,
    );
    const lines = text.split("\n");
    expect(lines[0]).toBe("Hola Lo de Marta! Quiero hacer este pedido:");
    expect(lines[1]).toMatch(/^- 2 x Burger · Doble \(\+ 2 x Cheddar\) · \$\s?16\.000$/);
    expect(lines[2]).toBe("  Nota: sin cebolla");
    expect(lines[3]).toMatch(/^- 1 x Papas · \$\s?2\.000$/);
    expect(lines[4]).toMatch(/^Total: \$\s?18\.000$/);
  });

  it("skips lines of products that are not in the menu", () => {
    expect(cartWhatsappText("X", [line({ productId: "gone" })], products)).toMatch(/^Hola X! Quiero hacer este pedido:\nTotal: /);
  });
});
