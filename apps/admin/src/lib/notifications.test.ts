import { describe, expect, it } from "vitest";
import type { PermissionKey } from "@menucito/shared";
import { canSeeBell, notificationTarget, unreadBadge } from "./notifications";

const access = (...keys: PermissionKey[]) => ({ can: (key: PermissionKey) => keys.includes(key) });

describe("canSeeBell", () => {
  it("needs a permission to fix at least one of the problems", () => {
    expect(canSeeBell(access("orders.status"))).toBe(true);
    expect(canSeeBell(access("integrations.edit"))).toBe(true);
    expect(canSeeBell(access("orders.view", "integrations.view"))).toBe(false);
  });
});

describe("notificationTarget", () => {
  it("opens the order of a failed notice and Integraciones for a lost connection", () => {
    expect(notificationTarget({ type: "order_notice_failed", orderId: "o1" })).toEqual({
      to: "/pedidos",
      state: { showActiveOrders: true, openOrderId: "o1" },
    });
    expect(notificationTarget({ type: "whatsapp_disconnected", orderId: null })).toEqual({ to: "/integraciones" });
  });
});

describe("unreadBadge", () => {
  it("hides zero and caps at 9+", () => {
    expect([0, 1, 9, 10].map(unreadBadge)).toEqual([null, "1", "9", "9+"]);
  });
});
