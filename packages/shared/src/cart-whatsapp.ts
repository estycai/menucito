import type { PublicAddonGroup } from "./addons";
import { cartTotalCents, lineTotalCents, type CartLine, type MenuProduct } from "./cart";
import { formatArs, formatOrderItemName } from "./catalog";

/** What the cart sends when the store cannot take online orders this month (plan cap, spec 25). */
export const ORDER_LIMIT_MESSAGES = {
  limitReached: "Este local no está tomando pedidos online este mes.",
  orderByWhatsapp: "Pedí por WhatsApp",
} as const;

/**
 * Text of a WhatsApp message with the cart, for stores that hit their monthly online-orders cap: one line
 * per cart line (quantity, product, variant, addons and note) plus the total. No order is created.
 */
export function cartWhatsappText(
  storeName: string,
  lines: readonly CartLine[],
  products: ReadonlyMap<string, MenuProduct & { name: string }>,
  addonGroups: readonly PublicAddonGroup[] = [],
): string {
  const addonNames = new Map(addonGroups.flatMap((group) => group.addons.map((addon) => [addon.id, addon.name] as const)));
  const rows = lines.flatMap((line) => {
    const product = products.get(line.productId);
    if (!product) return [];
    const variant = line.variantId ? product.variants.find((v) => v.id === line.variantId) : undefined;
    const addons = line.addons
      .map((a) => {
        const name = addonNames.get(a.addonId);
        return name ? (a.quantity > 1 ? `${a.quantity} x ${name}` : name) : null;
      })
      .filter((name): name is string => name !== null);
    const total = lineTotalCents(product, line.variantId, line.quantity, line.addons, addonGroups);
    let row = `- ${line.quantity} x ${formatOrderItemName(product.name, variant?.name)}`;
    if (addons.length > 0) row += ` (+ ${addons.join(", ")})`;
    row += ` · ${formatArs(total)}`;
    if (line.notes) row += `\n  Nota: ${line.notes}`;
    return [row];
  });
  const total = cartTotalCents(lines, products, addonGroups);
  return [`Hola ${storeName}! Quiero hacer este pedido:`, ...rows, `Total: ${formatArs(total)}`].join("\n");
}
