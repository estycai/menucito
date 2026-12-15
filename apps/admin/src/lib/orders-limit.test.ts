import { describe, expect, it } from "vitest";
import { ordersLimitNotice } from "./orders-limit";

describe("ordersLimitNotice", () => {
  it("says nothing when unlimited or far from the cap", () => {
    expect(ordersLimitNotice(500, null)).toBeNull();
    expect(ordersLimitNotice(39, 50)).toBeNull();
  });

  it("warns with the orders left from 10 down", () => {
    expect(ordersLimitNotice(40, 50)).toEqual({
      reached: false,
      text: "Te quedan 10 pedidos online este mes. Pasate a Común para pedidos ilimitados.",
    });
    expect(ordersLimitNotice(49, 50)?.text).toBe("Te queda 1 pedido online este mes. Pasate a Común para pedidos ilimitados.");
  });

  it("tells the owner the cap was reached", () => {
    expect(ordersLimitNotice(50, 50)).toEqual({
      reached: true,
      text: "Llegaste a los 50 pedidos online del mes. Tus clientes te pueden escribir por WhatsApp.",
    });
    expect(ordersLimitNotice(53, 50)?.reached).toBe(true);
  });
});
