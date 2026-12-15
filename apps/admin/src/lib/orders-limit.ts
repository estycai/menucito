import { ORDERS_WARNING_REMAINING } from "@menucito/shared";

/**
 * Owner banner about the monthly online-orders cap (spec 25): `null` while far from it or unlimited,
 * a warning with the orders left, or the "reached" notice at the cap.
 */
export function ordersLimitNotice(ordersThisMonth: number, maxMonthlyOrders: number | null): { reached: boolean; text: string } | null {
  if (maxMonthlyOrders === null) return null;
  const left = Math.max(0, maxMonthlyOrders - ordersThisMonth);
  if (left === 0) {
    return {
      reached: true,
      text: `Llegaste a los ${maxMonthlyOrders} pedidos online del mes. Tus clientes te pueden escribir por WhatsApp.`,
    };
  }
  if (left > ORDERS_WARNING_REMAINING) return null;
  return {
    reached: false,
    text: `Te ${left === 1 ? "queda 1 pedido online" : `quedan ${left} pedidos online`} este mes. Pasate a Común para pedidos ilimitados.`,
  };
}
