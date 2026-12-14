import { describe, expect, it } from "vitest";
import type { OrderDetail, PublicMenuProduct } from "@menucito/shared";
import {
  addEditLine,
  editLinesChanged,
  editLinesSubtotal,
  editRequestItems,
  linesFromOrder,
  removeEditLine,
  setEditLineQuantity,
} from "./edit-order";

const order: Pick<OrderDetail, "items"> = {
  items: [
    {
      id: "item-1",
      orderId: "order-1",
      productId: "burger",
      variantId: null,
      position: 0,
      name: "Hamburguesa",
      unitPriceCents: 900_000,
      quantity: 1,
      options: [{ name: "Bacon", quantity: 2, includedQty: 1, extraPriceCents: 50_000 }],
      notes: null,
    },
  ],
};

const fries: PublicMenuProduct = {
  id: "fries",
  name: "Papas",
  description: "",
  priceCents: 300_000,
  imageUrl: null,
  available: true,
  variants: [],
  addonGroupIds: [],
};

describe("22: edit order lines", () => {
  it("starts from the order's lines with their original price", () => {
    const lines = linesFromOrder(order);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "existing", itemId: "item-1", unitPriceCents: 900_000, quantity: 1 });
    expect(lines[0]!.detail).not.toBe("");
    expect(editLinesChanged(order, lines)).toBe(false);
  });

  it("adds products, merging identical selections, and builds the request", () => {
    let lines = linesFromOrder(order);
    const first = addEditLine(lines, fries, {}, 1);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = addEditLine(first.lines, fries, {}, 2);
    if (!second.ok) throw new Error("expected ok");
    lines = setEditLineQuantity(second.lines, "item:item-1", 3);

    expect(lines).toHaveLength(2);
    expect(editLinesSubtotal(lines)).toBe(3 * 900_000 + 3 * 300_000);
    expect(editLinesChanged(order, lines)).toBe(true);
    expect(editRequestItems(lines)).toEqual([
      { itemId: "item-1", quantity: 3 },
      { productId: "fries", variantId: null, quantity: 3, notes: null },
    ]);
  });

  it("keeps quantities between 1 and 20 and removes lines on request", () => {
    const lines = linesFromOrder(order);
    expect(setEditLineQuantity(lines, "item:item-1", 0)[0]!.quantity).toBe(1);
    expect(setEditLineQuantity(lines, "item:item-1", 99)[0]!.quantity).toBe(20);
    expect(removeEditLine(lines, "item:item-1")).toEqual([]);
    expect(editLinesChanged(order, [])).toBe(true);
  });
});
