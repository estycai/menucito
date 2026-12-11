import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Category, OrderDetail, OrderEditPreview, Product } from "@menucito/shared";
import { errorCode, ownerWithRestaurant, staffClient, type OwnerFixture } from "./helpers";

const BURGER = 900_000;
const FRIES = 300_000;

async function catalog(owner: OwnerFixture) {
  const category = (await (await owner.client.post("/api/categories", { name: "Burgers" })).json()) as Category;
  const create = async (name: string, priceCents: number) => {
    const res = await owner.client.post("/api/products", { categoryId: category.id, name, priceCents, available: true });
    expect(res.status).toBe(201);
    return (await res.json()) as Product;
  };
  return { burger: await create("Hamburguesa", BURGER), fries: await create("Papas", FRIES) };
}

async function enableSplit(owner: OwnerFixture) {
  const res = await owner.client.patch("/api/restaurants/me/settings", {
    paymentMethods: [
      { method: "cash", enabled: true },
      { method: "transfer", enabled: true, alias: "marta.burgers", holderName: "Marta Gómez" },
      { method: "split", enabled: true },
    ],
  });
  expect(res.status).toBe(200);
}

async function createOrder(owner: OwnerFixture, productId: string, overrides: Record<string, unknown> = {}) {
  const res = await owner.client.post("/api/orders", {
    items: [{ productId, quantity: 1 }],
    customer: { name: "Juan Pérez", phone: "11 5555-1234" },
    fulfillment: "takeaway",
    paymentMethod: "cash",
    source: "whatsapp",
    clientOrderId: crypto.randomUUID(),
    expectedTotalCents: BURGER,
    ...overrides,
  });
  expect(res.status).toBe(201);
  return (await res.json()) as OrderDetail;
}

const preview = (owner: OwnerFixture, order: OrderDetail, body: Record<string, unknown>) =>
  owner.client.post(`/api/orders/${order.id}/items/preview`, { expectedUpdatedAt: order.updatedAt, ...body });

const save = (client: OwnerFixture["client"], order: OrderDetail, body: Record<string, unknown>) =>
  client.put(`/api/orders/${order.id}/items`, { expectedUpdatedAt: order.updatedAt, ...body });

/** Existing burger line ×`quantity` plus `extra` new lines. */
const lines = (order: OrderDetail, quantity: number, extra: Record<string, unknown>[] = []) => [
  { itemId: order.items[0]!.id, quantity },
  ...extra,
];

describe("22: editing the products of an order", () => {
  it("adds a product and changes a quantity, keeping the old line's price", async () => {
    const owner = await ownerWithRestaurant();
    const { burger, fries } = await catalog(owner);
    const order = await createOrder(owner, burger.id);
    // The menu price goes up after the order: the existing line keeps what the customer was told.
    expect((await owner.client.patch(`/api/products/${burger.id}`, { priceCents: 1_000_000 })).status).toBe(200);

    const items = lines(order, 2, [{ productId: fries.id, quantity: 1 }, { productId: burger.id, quantity: 1 }]);
    const previewRes = await preview(owner, order, { items });
    expect(previewRes.status).toBe(200);
    const summary = (await previewRes.json()) as OrderEditPreview;
    const total = 2 * BURGER + FRIES + 1_000_000;
    expect(summary).toMatchObject({
      subtotalCents: total,
      shippingCents: 0,
      totalCents: total,
      previousTotalCents: BURGER,
      differenceCents: total - BURGER,
      paid: false,
      cashChanges: [],
      cashNote: null,
    });

    const res = await save(owner.client, order, { items, expectedTotalCents: total });
    expect(res.status).toBe(200);
    const updated = (await res.json()) as OrderDetail;
    expect(updated.totalCents).toBe(total);
    expect(updated.status).toBe("new");
    expect(updated.items.map((item) => [item.name, item.unitPriceCents, item.quantity, item.position])).toEqual([
      ["Hamburguesa", BURGER, 2, 0],
      ["Papas", FRIES, 1, 1],
      ["Hamburguesa", 1_000_000, 1, 2],
    ]);
    expect(updated.items[0]!.id).toBe(order.items[0]!.id);
    expect(updated.updatedAt).toBeGreaterThan(order.updatedAt);
  });

  it("removes a line but never leaves the order empty", async () => {
    const owner = await ownerWithRestaurant();
    const { burger, fries } = await catalog(owner);
    const order = await createOrder(owner, burger.id, {
      items: [
        { productId: burger.id, quantity: 1 },
        { productId: fries.id, quantity: 1 },
      ],
      expectedTotalCents: BURGER + FRIES,
    });

    const empty = await save(owner.client, order, { items: [], expectedTotalCents: 0 });
    expect(empty.status).toBe(422);

    const res = await save(owner.client, order, { items: [{ itemId: order.items[1]!.id, quantity: 2 }], expectedTotalCents: 2 * FRIES });
    expect(res.status).toBe(200);
    expect(((await res.json()) as OrderDetail).items.map((item) => item.name)).toEqual(["Papas"]);
  });

  it("refuses orders that left the editable statuses", async () => {
    const owner = await ownerWithRestaurant();
    const { burger } = await catalog(owner);
    const order = await createOrder(owner, burger.id);
    expect((await owner.client.patch(`/api/orders/${order.id}/status`, { status: "cancelled" })).status).toBe(200);
    const fresh = (await (await owner.client.get(`/api/orders/${order.id}`)).json()) as OrderDetail;

    const res = await save(owner.client, fresh, { items: lines(fresh, 2), expectedTotalCents: 2 * BURGER });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("ORDER_NOT_EDITABLE");
  });

  it("answers CONCURRENT_MODIFICATION when the order changed since it was read", async () => {
    const owner = await ownerWithRestaurant();
    const { burger } = await catalog(owner);
    const order = await createOrder(owner, burger.id);
    expect((await owner.client.patch(`/api/orders/${order.id}/status`, { status: "preparing" })).status).toBe(200);

    const res = await save(owner.client, order, { items: lines(order, 2), expectedTotalCents: 2 * BURGER });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("CONCURRENT_MODIFICATION");

    // The same edit from the fresh order goes through, in preparing too.
    const fresh = (await (await owner.client.get(`/api/orders/${order.id}`)).json()) as OrderDetail;
    expect((await save(owner.client, fresh, { items: lines(fresh, 2), expectedTotalCents: 2 * BURGER })).status).toBe(200);
    // ...and saving twice from the same read is refused the second time.
    const again = await save(owner.client, fresh, { items: lines(fresh, 3), expectedTotalCents: 3 * BURGER });
    expect(await errorCode(again)).toBe("CONCURRENT_MODIFICATION");
  });

  it("checks the expected total, the minimum and the lines", async () => {
    const owner = await ownerWithRestaurant();
    const { burger } = await catalog(owner);
    const order = await createOrder(owner, burger.id, { items: [{ productId: burger.id, quantity: 2 }], expectedTotalCents: 2 * BURGER });

    const wrongTotal = await save(owner.client, order, { items: lines(order, 3), expectedTotalCents: 2 * BURGER });
    expect(await errorCode(wrongTotal)).toBe("PRICE_CHANGED");

    expect((await owner.client.patch("/api/restaurants/me/settings", { minOrderCents: 1_500_000 })).status).toBe(200);
    const below = await save(owner.client, order, { items: lines(order, 1), expectedTotalCents: BURGER });
    expect(below.status).toBe(409);
    expect(await errorCode(below)).toBe("BELOW_MINIMUM");

    const unknown = await save(owner.client, order, { items: [{ itemId: "nope", quantity: 2 }], expectedTotalCents: 2 * BURGER });
    expect(await errorCode(unknown)).toBe("VALIDATION_ERROR");

    const repeated = await save(owner.client, order, {
      items: [...lines(order, 1), ...lines(order, 1)],
      expectedTotalCents: 2 * BURGER,
    });
    expect(await errorCode(repeated)).toBe("VALIDATION_ERROR");

    const both = await save(owner.client, order, {
      items: [{ itemId: order.items[0]!.id, productId: burger.id, quantity: 2 }],
      expectedTotalCents: 2 * BURGER,
    });
    expect(both.status).toBe(422);
  });

  it("moves the open cash of a paid cash order and summarizes it", async () => {
    const owner = await ownerWithRestaurant();
    const { burger, fries } = await catalog(owner);
    expect((await owner.client.post("/api/cash-sessions", { openingCashCents: 0, openingTransferCents: 0 })).status).toBe(201);
    const order = await createOrder(owner, burger.id, { markPaid: true });
    expect(order.paymentStatus).toBe("paid");

    const items = lines(order, 1, [{ productId: fries.id, quantity: 1 }]);
    const summary = (await (await preview(owner, order, { items })).json()) as OrderEditPreview;
    expect(summary).toMatchObject({
      paid: true,
      differenceCents: FRIES,
      cashChanges: [{ label: `Venta en efectivo del pedido #${order.number}`, fromCents: BURGER, toCents: BURGER + FRIES }],
      cashNote: null,
    });

    const res = await save(owner.client, order, { items, expectedTotalCents: BURGER + FRIES });
    expect(res.status).toBe(200);
    expect(((await res.json()) as OrderDetail).paymentStatus).toBe("paid");
    const current = (await (await owner.client.get("/api/cash-sessions/current")).json()) as {
      totals: { cash: { salesCents: number } };
    };
    expect(current.totals.cash.salesCents).toBe(BURGER + FRIES);
  });

  it("replaces the split incomes of a paid split order, charging the difference as chosen", async () => {
    const owner = await ownerWithRestaurant();
    const { burger, fries } = await catalog(owner);
    await enableSplit(owner);
    expect((await owner.client.post("/api/cash-sessions", { openingCashCents: 0, openingTransferCents: 0 })).status).toBe(201);
    const order = await createOrder(owner, burger.id, { paymentMethod: "split", splitCashCents: 400_000, markPaid: true });
    const items = lines(order, 1, [{ productId: fries.id, quantity: 1 }]);

    const byTransfer = (await (await preview(owner, order, { items, splitDifferenceMethod: "transfer" })).json()) as OrderEditPreview;
    expect(byTransfer.splitCashCents).toBe(400_000);
    expect(byTransfer.cashChanges).toEqual([
      { label: `Ingreso en efectivo del pedido #${order.number}`, fromCents: 400_000, toCents: 400_000 },
      { label: `Ingreso por transferencia del pedido #${order.number}`, fromCents: 500_000, toCents: 500_000 + FRIES },
    ]);

    const res = await save(owner.client, order, { items, splitDifferenceMethod: "cash", expectedTotalCents: BURGER + FRIES });
    expect(res.status).toBe(200);
    expect(((await res.json()) as OrderDetail).splitCashCents).toBe(400_000 + FRIES);
    const incomes = await env.DB.prepare("SELECT method, amount_cents FROM cash_movements WHERE order_id = ? ORDER BY method")
      .bind(order.id)
      .all<{ method: string; amount_cents: number }>();
    expect(incomes.results).toEqual([
      { method: "cash", amount_cents: 400_000 + FRIES },
      { method: "transfer", amount_cents: 500_000 },
    ]);
  });

  it("refuses a split that no longer fits and drops a tendered amount that falls short", async () => {
    const owner = await ownerWithRestaurant();
    const { burger } = await catalog(owner);
    await enableSplit(owner);
    const split = await createOrder(owner, burger.id, {
      items: [{ productId: burger.id, quantity: 2 }],
      paymentMethod: "split",
      splitCashCents: 1_000_000,
      expectedTotalCents: 2 * BURGER,
    });
    // Down to one burger, giving the difference back by transfer: the cash part would exceed the total.
    const tooMuch = await save(owner.client, split, {
      items: lines(split, 1),
      splitDifferenceMethod: "transfer",
      expectedTotalCents: BURGER,
    });
    expect(await errorCode(tooMuch)).toBe("VALIDATION_ERROR");

    const cash = await createOrder(owner, burger.id, { cashTenderedCents: 1_000_000 });
    const res = await save(owner.client, cash, { items: lines(cash, 2), expectedTotalCents: 2 * BURGER });
    expect(((await res.json()) as OrderDetail).cashTenderedCents).toBeNull();
  });

  it("refuses an order paid into a cash session that is already closed", async () => {
    const owner = await ownerWithRestaurant();
    const { burger } = await catalog(owner);
    expect((await owner.client.post("/api/cash-sessions", { openingCashCents: 0, openingTransferCents: 0 })).status).toBe(201);
    const order = await createOrder(owner, burger.id, { markPaid: true });
    const closed = await owner.client.post("/api/cash-sessions/current/close", { countedCashCents: BURGER, countedTransferCents: 0 });
    expect(closed.status).toBe(200);

    const res = await save(owner.client, order, { items: lines(order, 2), expectedTotalCents: 2 * BURGER });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("CASH_SESSION_CLOSED");
  });

  it("says the courier collects the new total on a paid delivery cash order", async () => {
    const owner = await ownerWithRestaurant();
    const { burger } = await catalog(owner);
    const order = await createOrder(owner, burger.id, {
      fulfillment: "delivery",
      customer: { name: "Juan", phone: "11 5555 1234", address: "Calle 1" },
      markPaid: true,
    });
    const summary = (await (await preview(owner, order, { items: lines(order, 2) })).json()) as OrderEditPreview;
    expect(summary.cashChanges).toEqual([]);
    expect(summary.cashNote).toContain("El repartidor tiene que cobrar");
  });

  it("quotes the zone again, so a bigger order can reach free shipping", async () => {
    const owner = await ownerWithRestaurant();
    const { burger } = await catalog(owner);
    const STORE = { lat: -34.6037, lng: -58.3816 };
    const NEAR = { lat: -34.6037, lng: -58.3767 };
    const location = { deliveryMode: "zones", address: "Av. Corrientes 1234, CABA", addressNotes: null, ...STORE, placeId: null };
    expect((await owner.client.put("/api/restaurants/me/location", location)).status).toBe(200);
    const zone = { name: "Centro", color: "#C2410C", active: true, shape: "radius", radiusM: 1000, pricing: "fixed", priceCents: 50_000, freeFromCents: 2_000_000 };
    expect((await owner.client.put("/api/restaurants/me/delivery-zones", { zones: [zone] })).status).toBe(200);

    const order = await createOrder(owner, burger.id, {
      fulfillment: "delivery",
      customer: { name: "Juan", phone: "11 5555 1234" },
      delivery: { placeId: null, ...NEAR, formattedAddress: "Calle 1", locality: null, unit: null, betweenStreets: null, label: null },
      expectedTotalCents: BURGER + 50_000,
    });
    expect(order.shippingCents).toBe(50_000);

    const res = await save(owner.client, order, { items: lines(order, 3), expectedTotalCents: 3 * BURGER });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ shippingCents: 0, totalCents: 3 * BURGER });
  });

  it("needs orders.edit", async () => {
    const owner = await ownerWithRestaurant();
    const { burger } = await catalog(owner);
    const order = await createOrder(owner, burger.id);

    const viewer = await staffClient({ permissions: ["orders.view"], owner });
    expect((await save(viewer.client, order, { items: lines(order, 2), expectedTotalCents: 2 * BURGER })).status).toBe(403);

    const editor = await staffClient({ permissions: ["orders.view", "orders.edit"], owner });
    expect((await save(editor.client, order, { items: lines(order, 2), expectedTotalCents: 2 * BURGER })).status).toBe(200);
  });
});
