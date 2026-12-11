import {
  CART_MESSAGES,
  MAX_CART_LINES,
  MAX_LINE_QUANTITY,
  describeChanges,
  describeOrderOptions,
  lineKey,
  unitPriceCents,
  type EditOrderItemsRequest,
  type OrderDetail,
  type PublicMenuProduct,
  type Quantities,
} from "@menucito/shared";

/**
 * A line of "Editar productos" (change 22): one already in the order, which keeps its price and only
 * changes quantity, or a product added now, priced from the current menu.
 */
export type EditLine =
  | { kind: "existing"; key: string; itemId: string; name: string; unitPriceCents: number; quantity: number; detail: string }
  | {
      kind: "new";
      key: string;
      productId: string;
      name: string;
      unitPriceCents: number;
      quantity: number;
      choices: Quantities;
      detail: string;
    };

export function linesFromOrder(order: Pick<OrderDetail, "items">): EditLine[] {
  return order.items.map((item) => ({
    kind: "existing",
    key: `item:${item.id}`,
    itemId: item.id,
    name: item.name,
    unitPriceCents: item.unitPriceCents,
    quantity: item.quantity,
    detail: describeOrderOptions(item.options).join(", "),
  }));
}

export type AddEditLineResult = { ok: true; lines: EditLine[] } | { ok: false; message: string };

/** Adds a product; the same product with the same choices added again sums onto its new line. */
export function addEditLine(
  lines: readonly EditLine[],
  product: PublicMenuProduct,
  choices: Quantities,
  quantity: number,
): AddEditLineResult {
  const key = `new:${lineKey(product.id, product.ingredients, choices)}`;
  const existing = lines.find((line) => line.key === key);
  if (existing) {
    const next = Math.min(MAX_LINE_QUANTITY, existing.quantity + quantity);
    return { ok: true, lines: lines.map((line) => (line.key === key ? { ...line, quantity: next } : line)) };
  }
  if (lines.length >= MAX_CART_LINES) return { ok: false, message: CART_MESSAGES.cartLimit };
  return {
    ok: true,
    lines: [
      ...lines,
      {
        kind: "new",
        key,
        productId: product.id,
        name: product.name,
        unitPriceCents: unitPriceCents(product, choices),
        quantity: Math.min(MAX_LINE_QUANTITY, Math.max(1, quantity)),
        choices,
        detail: describeChanges(product.ingredients, choices).join(", "),
      },
    ],
  };
}

/** Quantity between 1 and the line cap; removing is a separate action so a line never hits 0 by accident. */
export function setEditLineQuantity(lines: readonly EditLine[], key: string, quantity: number): EditLine[] {
  const next = Math.min(MAX_LINE_QUANTITY, Math.max(1, quantity));
  return lines.map((line) => (line.key === key ? { ...line, quantity: next } : line));
}

export function removeEditLine(lines: readonly EditLine[], key: string): EditLine[] {
  return lines.filter((line) => line.key !== key);
}

/** Subtotal shown while the API preview loads (the API recomputes everything anyway). */
export function editLinesSubtotal(lines: readonly EditLine[]): number {
  return lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
}

/** Whether the lines differ from the order's: nothing to save otherwise. */
export function editLinesChanged(order: Pick<OrderDetail, "items">, lines: readonly EditLine[]): boolean {
  if (lines.some((line) => line.kind === "new")) return true;
  if (lines.length !== order.items.length) return true;
  return lines.some((line, index) => {
    const item = order.items[index];
    return line.kind !== "existing" || !item || item.id !== line.itemId || item.quantity !== line.quantity;
  });
}

export function editRequestItems(lines: readonly EditLine[]): EditOrderItemsRequest["items"] {
  return lines.map((line) =>
    line.kind === "existing"
      ? { itemId: line.itemId, quantity: line.quantity }
      : { productId: line.productId, quantity: line.quantity, choices: { ...line.choices } },
  );
}
