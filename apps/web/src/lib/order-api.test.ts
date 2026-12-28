import { describe, expect, it, vi } from "vitest";
import type { CreateOrderRequestInput, CreateOrderResponse } from "@menucito/shared";
import {
  ORDER_SUBMIT_MESSAGES,
  ORDER_SUBMIT_TIMEOUT_MS,
  buildOrderRequest,
  orderFailureAction,
  refreshMenu,
  submitOrder,
} from "./order-api";

const sampleBody: CreateOrderRequestInput = {
  items: [{ productId: "p1", variantId: null, quantity: 1, notes: null }],
  customer: { name: "Juan", phone: "5491155551234", address: "Calle 1" },
  fulfillment: "delivery",
  paymentMethod: "cash",
  clientOrderId: "10000000-0000-4000-8000-000000000001",
  expectedTotalCents: 500_000,
  tipCents: 0,
  delivery: null,
};

const sampleSuccessResponse: CreateOrderResponse = {
  order: {
    number: 1,
    fulfillment: "delivery",
    paymentMethod: "cash",
    splitCashCents: null,
    cashTenderedCents: null,
    paymentBreakdown: { cashCents: 500_000, transferCents: 0, tenderedCents: null, changeCents: null },
    customerName: "Juan",
    customerPhone: "5491155551234",
    deliveryAddress: "Calle 1",
    subtotalCents: 500_000,
    shippingCents: 0,
    deliveryFeePending: false,
    discountCents: 0,
    couponCode: null,
    tipCents: 0,
    totalCents: 500_000,
    items: [],
  },
  whatsappUrl: "https://wa.me/5491112345678?text=test",
  payment: null,
};

describe("submitOrder", () => {
  it("returns ok: true on 201 response", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(sampleSuccessResponse), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const result = await submitOrder("http://api.local", "marta", sampleBody, mockFetch);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.status).toBe(201);
      expect(result.data.order.number).toBe(1);
    }
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("returns ok: false with error code on 409 response", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "PRICE_CHANGED", message: "Price changed" } }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const result = await submitOrder("http://api.local", "marta", sampleBody, mockFetch);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(409);
      expect(result.code).toBe("PRICE_CHANGED");
    }
  });

  it("handles network failure and returns NETWORK_ERROR", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error("Connection refused"));

    const result = await submitOrder("http://api.local", "marta", sampleBody, mockFetch);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });
});

describe("refreshMenu", () => {
  it("fetches public menu with cache: no-store", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ restaurant: { name: "Lo de Marta" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const menu = await refreshMenu("http://api.local", "marta", mockFetch);
    expect(menu?.restaurant.name).toBe("Lo de Marta");
    expect(mockFetch).toHaveBeenCalledWith("http://api.local/api/public/menus/marta", {
      cache: "no-store",
    });
  });

  it("returns null on fetch error", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error("404"));
    const menu = await refreshMenu("http://api.local", "marta", mockFetch);
    expect(menu).toBeNull();
  });
});

describe("orderFailureAction (scenarios 60 and 61)", () => {
  it.each([
    ["PRICE_CHANGED", { kind: "refreshMenu" }],
    ["PRODUCT_UNAVAILABLE", { kind: "refreshMenu" }],
    ["STORE_PAUSED", { kind: "paused" }],
    ["LOCAL_PAUSED", { kind: "paused" }],
    ["STORE_CLOSED", { kind: "closed" }],
    ["BELOW_MINIMUM", { kind: "belowMinimum" }],
    ["PAYMENT_METHOD_NOT_ACCEPTED", { kind: "refreshPaymentMethods" }],
    ["FULFILLMENT_NOT_OFFERED", { kind: "refreshFulfillments" }],
    ["DELIVERY_LOCATION_REQUIRED", { kind: "refreshMenu" }],
  ])("maps 409 %s", (code, action) => {
    expect(orderFailureAction({ status: 409, code })).toEqual(action);
  });

  it("maps 409 ORDER_LIMIT_REACHED to the WhatsApp fallback (spec 25)", () => {
    expect(orderFailureAction({ status: 409, code: "ORDER_LIMIT_REACHED" })).toEqual({ kind: "orderLimit" });
  });

  it("maps 422 OUT_OF_COVERAGE to the coverage popup", () => {
    expect(orderFailureAction({ status: 422, code: "OUT_OF_COVERAGE" })).toEqual({ kind: "outOfCoverage" });
  });

  it("maps 429 TOO_MANY_ORDERS to its message", () => {
    expect(orderFailureAction({ status: 429, code: "TOO_MANY_ORDERS" })).toEqual({
      kind: "message",
      message: "Ya enviaste varios pedidos. Esperá unos minutos o escribile al local.",
    });
  });

  it.each([
    [422, "VALIDATION_ERROR"],
    [0, "NETWORK_ERROR"],
    [500, "INTERNAL_ERROR"],
    [503, "UNKNOWN"],
    [413, "BODY_TOO_LARGE"],
  ])("maps %i %s to the generic retry message", (status, code) => {
    expect(orderFailureAction({ status, code })).toEqual({
      kind: "message",
      message: "No pudimos enviar tu pedido. Probá de nuevo.",
    });
    expect(ORDER_SUBMIT_MESSAGES.retry).toBe("No pudimos enviar tu pedido. Probá de nuevo.");
  });

  it("treats an aborted (timed out) request as a network error", async () => {
    const abort = Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
    const result = await submitOrder("http://api.local", "marta", sampleBody, vi.fn().mockRejectedValue(abort));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(orderFailureAction(result)).toEqual({ kind: "message", message: ORDER_SUBMIT_MESSAGES.retry });
  });
});

describe("submitOrder timeout", () => {
  it("keeps the timeout armed while the response body is read", async () => {
    vi.useFakeTimers();
    try {
      const stalledFetch = vi.fn((_url: string, init?: RequestInit) =>
        Promise.resolve({
          ok: true,
          status: 201,
          json: () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () =>
                reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError" })),
              );
            }),
        } as unknown as Response),
      );
      const pending = submitOrder("http://api.local", "marta", sampleBody, stalledFetch as unknown as typeof fetch);
      await vi.advanceTimersByTimeAsync(ORDER_SUBMIT_TIMEOUT_MS);
      const result = await pending;
      expect(result).toMatchObject({ ok: false, status: 0, code: "NETWORK_ERROR" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("buildOrderRequest", () => {
  const lines = [{ productId: "p1", variantId: "v-doble", quantity: 2, notes: "Sin sal", unitPriceCents: 61_500 }];
  const token = "10000000-0000-4000-8000-000000000001";

  it("builds a delivery order with trimmed text and the address", () => {
    const values = { name: " Juan ", phone: " 11 5555 1234 ", fulfillment: "delivery", address: " Calle 1 ", payment: "cash", splitCash: "", cashTendered: "" } as const;
    expect(buildOrderRequest(values, lines, token, 123_000)).toEqual({
      clientOrderId: token,
      customer: { name: "Juan", phone: "11 5555 1234", address: "Calle 1" },
      fulfillment: "delivery",
      paymentMethod: "cash",
      expectedTotalCents: 123_000,
      items: [{ productId: "p1", variantId: "v-doble", quantity: 2, notes: "Sin sal", expectedUnitPriceCents: 61_500 }],
      delivery: null,
    });
  });

  it("sends the geocoded address instead of the typed one", () => {
    const values = { name: "Juan", phone: "1155551234", fulfillment: "delivery", address: "ignored", payment: "cash", splitCash: "", cashTendered: "" } as const;
    const delivery = {
      placeId: "ChIJ-1",
      lat: -34.6,
      lng: -58.4,
      formattedAddress: "Av. Corrientes 1500, CABA",
      locality: "Buenos Aires",
      unit: "3B",
      betweenStreets: null,
      label: "home",
    } as const;
    const request = buildOrderRequest(values, lines, token, 100, delivery);
    expect(request.customer.address).toBeNull();
    expect(request.delivery).toEqual(delivery);
    expect(request.delivery).not.toBe(delivery);
  });

  it("never sends a geocoded address with a takeaway order", () => {
    const values = { name: "Juan", phone: "1155551234", fulfillment: "takeaway", address: "", payment: "cash", splitCash: "", cashTendered: "" } as const;
    const delivery = { placeId: null, lat: 0, lng: 0, formattedAddress: "x", locality: null, unit: null, betweenStreets: null, label: null };
    expect(buildOrderRequest(values, lines, token, 100, delivery).delivery).toBeNull();
  });

  it("drops the address on takeaway orders", () => {
    const values = { name: "Juan", phone: "1155551234", fulfillment: "takeaway", address: "Calle 1", payment: "transfer", splitCash: "", cashTendered: "" } as const;
    const request = buildOrderRequest(values, lines, token, 100);
    expect(request.fulfillment).toBe("takeaway");
    expect(request.customer.address).toBeNull();
    expect(request.paymentMethod).toBe("transfer");
  });

  it("includes variantId, notes and expectedUnitPriceCents on each item", () => {
    const values = { name: "Juan", phone: "1155551234", fulfillment: "takeaway", address: "", payment: "cash", splitCash: "", cashTendered: "" } as const;
    const request = buildOrderRequest(values, lines, token, 100);
    expect(request.items[0]).toEqual({
      productId: "p1",
      variantId: "v-doble",
      quantity: 2,
      notes: "Sin sal",
      expectedUnitPriceCents: 61_500,
    });
  });

  it("sends the tip the diner picked (13 scenario 35)", () => {
    const values = { name: "Juan", phone: "1155551234", fulfillment: "delivery", address: "Calle 1", payment: "transfer", splitCash: "", cashTendered: "" } as const;
    const request = buildOrderRequest(values, lines, token, 112_350, null, 12_350);
    expect(request.tipCents).toBe(12_350);
    expect(request.expectedTotalCents).toBe(112_350);
  });

  it("sends no tip field on cash or takeaway orders, even when the amount is 0 (13 scenario 36)", () => {
    const cash = { name: "Juan", phone: "1155551234", fulfillment: "delivery", address: "Calle 1", payment: "cash", splitCash: "", cashTendered: "" } as const;
    expect(buildOrderRequest(cash, lines, token, 100)).not.toHaveProperty("tipCents");

    const takeaway = { name: "Juan", phone: "1155551234", fulfillment: "takeaway", address: "", payment: "transfer", splitCash: "", cashTendered: "" } as const;
    expect(buildOrderRequest(takeaway, lines, token, 100)).not.toHaveProperty("tipCents");
  });
});
