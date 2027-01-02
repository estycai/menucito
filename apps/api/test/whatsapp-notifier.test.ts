import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { NotificationsResponse, OrderDetail, OrderMessageTemplate, OrderSummary } from "@menucito/shared";
import type { Env } from "../src/env";
import { createOrderMessagesRepository } from "../src/repositories/order-messages";
import { createOrdersRepository } from "../src/repositories/orders";
import { createWhatsappRepository } from "../src/repositories/whatsapp";
import { notificationsServiceFor } from "../src/services/notifications";
import { createWhatsappNotifier } from "../src/services/whatsapp-notifier";
import { WhatsappApiError, type WhatsappClient } from "../src/whatsapp/graph";
import { errorCode, ownerWithRestaurant, staffClient, unique, type OwnerFixture } from "./helpers";

const TOKEN_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const BASE_PHONE = "5491155551234";

interface FakeClient {
  client: WhatsappClient;
  sent: { to: string; body: string }[];
  failSend: boolean;
}

function fakeClient(): FakeClient {
  const fake: FakeClient = {
    sent: [],
    failSend: false,
    client: {
      exchangeCode: async () => ({ accessToken: "meta-token", expiresAt: null }),
      subscribeApp: async () => {},
      unsubscribeApp: async () => {},
      firstPhoneNumberId: async () => "phone-from-waba",
      phoneProfile: async () => ({
        displayPhone: "5491100000000",
        displayName: "Lo de Marta",
        onBusinessApp: true,
        registered: true,
      }),
      registerPhone: async () => {},
      businessVerified: async () => true,
      sendText: async (_phoneNumberId, _token, to, body) => {
        if (fake.failSend) throw new WhatsappApiError(131026, "undeliverable");
        fake.sent.push({ to, body });
        return { messageId: `wamid-${fake.sent.length}` };
      },
    },
  };
  return fake;
}

const bindings = (fake: FakeClient): Partial<Env> => ({
  META_APP_ID: "app-id",
  META_APP_SECRET: "app-secret",
  META_ES_CONFIG_ID: "config-id",
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: "verify-token",
  WHATSAPP_TOKEN_KEY: TOKEN_KEY,
  WHATSAPP_CLIENT: fake.client,
});

async function createCatalog(owner: OwnerFixture) {
  const category = (await (await owner.client.post("/api/categories", { name: "Burgers" })).json()) as { id: string };
  return (await (
    await owner.client.post("/api/products", {
      categoryId: category.id,
      name: "Hamburguesa",
      priceCents: 900_000,
      available: true,
    })
  ).json()) as { id: string };
}

async function setup(fake = fakeClient()) {
  const owner = await ownerWithRestaurant({ bindings: bindings(fake) });
  const product = await createCatalog(owner);
  return { owner, product, fake };
}

async function connect(owner: OwnerFixture) {
  const res = await owner.client.post("/api/integrations/whatsapp/connect", {
    code: `code-${unique()}`,
    wabaId: `waba-${unique()}`,
    phoneNumberId: `phone-${unique()}`,
  });
  expect(res.status).toBe(201);
}

async function saveTemplate(owner: OwnerFixture, targetStatus: OrderMessageTemplate["targetStatus"] = "preparing") {
  const res = await owner.client.put("/api/order-messages", {
    templates: [
      {
        fulfillment: "takeaway",
        targetStatus,
        body: "Hola {nombre}, el pedido #{numero} de {local} pasó a {estado}. Total {total}",
      },
    ],
  });
  expect(res.status).toBe(200);
}

async function createOrder(owner: OwnerFixture, productId: string, whatsappConsent = true): Promise<OrderDetail> {
  const res = await owner.client.post("/api/orders", {
    items: [{ productId, quantity: 1 }],
    customer: { name: "Juan Pérez", phone: "11 5555-1234" },
    fulfillment: "takeaway",
    paymentMethod: "cash",
    source: "local",
    whatsappConsent,
    clientOrderId: crypto.randomUUID(),
    expectedTotalCents: 900_000,
  });
  expect(res.status).toBe(201);
  return (await res.json()) as OrderDetail;
}

const notificationRow = (restaurantId: string, orderId: string, targetStatus = "preparing") =>
  env.DB.prepare(
    "SELECT * FROM order_notifications WHERE restaurant_id = ? AND order_id = ? AND target_status = ?",
  )
    .bind(restaurantId, orderId, targetStatus)
    .first<{
      id: string;
      channel: string;
      status: string;
      body: string;
      error_code: string | null;
      error_message: string | null;
      wa_message_id: string | null;
    }>();

const activeOrders = async (owner: OwnerFixture) =>
  ((await (await owner.client.get("/api/orders?status=active")).json()) as { orders: OrderSummary[] }).orders;

async function openWindow(restaurantId: string, at = Date.now()) {
  await env.DB.prepare("UPDATE customers SET wa_last_inbound_at = ? WHERE restaurant_id = ? AND phone = ?")
    .bind(at, restaurantId, BASE_PHONE)
    .run();
}

describe("whatsapp notifier: decision table", () => {
  it("leaves the notice for a person without a connection or with auto-send off", async () => {
    const { owner, product, fake } = await setup();
    await saveTemplate(owner);
    const order = await createOrder(owner, product.id);
    await openWindow(owner.restaurantId);

    // No connection.
    expect((await owner.client.patch(`/api/orders/${order.id}/status`, { status: "preparing" })).status).toBe(200);
    expect(await notificationRow(owner.restaurantId, order.id)).toMatchObject({ status: "pending_manual", channel: "manual" });

    // Connection but the switch is off.
    await connect(owner);
    await owner.client.patch("/api/integrations/whatsapp", { autoSend: false });
    const second = await createOrder(owner, product.id);
    expect((await owner.client.patch(`/api/orders/${second.id}/status`, { status: "preparing" })).status).toBe(200);
    expect(await notificationRow(owner.restaurantId, second.id)).toMatchObject({ status: "pending_manual" });
    expect(fake.sent).toHaveLength(0);
  });

  it("sends the default message when the store wrote none for the transition", async () => {
    const { owner, product } = await setup();
    await connect(owner);
    const order = await createOrder(owner, product.id);
    await openWindow(owner.restaurantId);
    expect((await owner.client.patch(`/api/orders/${order.id}/status`, { status: "ready" })).status).toBe(200);
    const row = await notificationRow(owner.restaurantId, order.id, "ready");
    expect(row).toMatchObject({ channel: "text", status: "sent" });
    expect(row?.body).toMatch(new RegExp(`^Hola Juan Pérez, tu pedido #${order.number} de .+ ya está listo para retirar\\.$`));
  });

  it("leaves no notice for a status turned off, and keeps the others", async () => {
    const { owner, product, fake } = await setup();
    await connect(owner);
    const saved = await owner.client.put("/api/order-messages", {
      templates: [{ fulfillment: "takeaway", targetStatus: "preparing", body: "", enabled: false }],
    });
    expect(saved.status).toBe(200);
    const order = await createOrder(owner, product.id);
    await openWindow(owner.restaurantId);
    expect((await owner.client.patch(`/api/orders/${order.id}/status`, { status: "preparing" })).status).toBe(200);
    expect(await notificationRow(owner.restaurantId, order.id)).toBeNull();
    expect(fake.sent).toHaveLength(0);
    expect((await owner.client.patch(`/api/orders/${order.id}/status`, { status: "ready" })).status).toBe(200);
    expect(await notificationRow(owner.restaurantId, order.id, "ready")).toMatchObject({ status: "sent" });
  });

  it("never sends by itself without permission, but leaves it for a person", async () => {
    const { owner, product, fake } = await setup();
    await connect(owner);
    const order = await createOrder(owner, product.id, false);
    await openWindow(owner.restaurantId);
    expect((await owner.client.patch(`/api/orders/${order.id}/status`, { status: "preparing" })).status).toBe(200);
    expect(await notificationRow(owner.restaurantId, order.id)).toMatchObject({ status: "pending_manual" });
    expect(fake.sent).toHaveLength(0);
  });

  it("skips a customer who opted out, and never offers Avisar", async () => {
    const { owner, product } = await setup();
    await connect(owner);
    const before = await createOrder(owner, product.id);
    await owner.client.patch(`/api/orders/${before.id}/status`, { status: "preparing" });
    await env.DB.prepare("UPDATE customers SET whatsapp_opt_out = 1 WHERE restaurant_id = ? AND phone = ?")
      .bind(owner.restaurantId, BASE_PHONE)
      .run();
    const after = await createOrder(owner, product.id);
    expect((await owner.client.patch(`/api/orders/${after.id}/status`, { status: "preparing" })).status).toBe(200);
    expect(await notificationRow(owner.restaurantId, after.id)).toMatchObject({ status: "skipped" });

    // Also the notice that was already waiting when the customer opted out.
    const list = await activeOrders(owner);
    expect(list.map((order) => order.pendingNotice)).toEqual([null, null]);
    const opened = await owner.client.post(`/api/orders/${before.id}/notifications/open`, {});
    expect(opened.status).toBe(409);
    expect(await errorCode(opened)).toBe("CUSTOMER_OPTED_OUT");
  });

  it("sends free text when the window is open, with the message rendered", async () => {
    const { owner, product, fake } = await setup();
    await connect(owner);
    await saveTemplate(owner);
    const order = await createOrder(owner, product.id);
    await openWindow(owner.restaurantId);

    const res = await owner.client.patch(`/api/orders/${order.id}/status`, { status: "preparing" });
    expect(res.status).toBe(200);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]).toEqual({
      to: BASE_PHONE,
      body: "Hola Juan Pérez, el pedido #1 de Lo de Marta pasó a {estado}. Total $9.000",
    });
    expect(await notificationRow(owner.restaurantId, order.id)).toMatchObject({
      channel: "text",
      status: "sent",
      wa_message_id: "wamid-1",
    });

    const integration = (await (await owner.client.get("/api/integrations/whatsapp")).json()) as {
      stats: { sent: number; free: number; failed: number };
    };
    expect(integration.stats).toEqual({ sent: 1, free: 1, failed: 0 });
  });

  it("leaves pending_manual without sending when the window is closed, and never uses a template", async () => {
    const { owner, product, fake } = await setup();
    await connect(owner);
    await saveTemplate(owner);
    const order = await createOrder(owner, product.id);

    expect((await owner.client.patch(`/api/orders/${order.id}/status`, { status: "preparing" })).status).toBe(200);
    expect(fake.sent).toHaveLength(0);
    expect(await notificationRow(owner.restaurantId, order.id)).toMatchObject({
      channel: "manual",
      status: "pending_manual",
      wa_message_id: null,
    });

    expect((await activeOrders(owner))[0]).toMatchObject({
      id: order.id,
      pendingNotice: { status: "pending_manual", body: expect.stringContaining("Hola Juan Pérez"), openedAt: null },
      whatsappWindowOpen: false,
      whatsappOptIn: true,
    });

    const detail = (await (await owner.client.get(`/api/orders/${order.id}`)).json()) as {
      whatsappWindowOpen: boolean;
      whatsappOptIn: boolean;
    };
    expect(detail).toMatchObject({ whatsappWindowOpen: false, whatsappOptIn: true });
  });

  it("answers 200 even when Meta fails, and stores the failure with a Spanish reason", async () => {
    const { owner, product, fake } = await setup();
    await connect(owner);
    await saveTemplate(owner);
    const order = await createOrder(owner, product.id);
    await openWindow(owner.restaurantId);
    fake.failSend = true;

    const res = await owner.client.patch(`/api/orders/${order.id}/status`, { status: "preparing" });
    expect(res.status).toBe(200);
    expect(await notificationRow(owner.restaurantId, order.id)).toMatchObject({
      status: "failed",
      error_code: "131026",
      error_message: "El cliente no puede recibir mensajes de WhatsApp en ese número.",
    });

    expect((await activeOrders(owner))[0]?.pendingNotice?.status).toBe("failed");

    const integration = (await (await owner.client.get("/api/integrations/whatsapp")).json()) as {
      stats: { sent: number; free: number; failed: number };
    };
    expect(integration.stats).toEqual({ sent: 0, free: 0, failed: 1 });
  });

  it("creates one notice at most for the same order and transition", async () => {
    const { owner, product, fake } = await setup();
    await connect(owner);
    await saveTemplate(owner);
    const order = await createOrder(owner, product.id);
    await openWindow(owner.restaurantId);

    const notifier = createWhatsappNotifier({
      repo: createWhatsappRepository(env.DB),
      qrSessions: { find: async () => null },
      qr: { send: async () => false },
      orders: createOrdersRepository(env.DB),
      orderMessages: createOrderMessagesRepository(env.DB),
      bell: notificationsServiceFor(env.DB),
      client: fake.client,
      tokenKey: TOKEN_KEY,
    });
    await notifier.onStatusChanged(owner.restaurantId, order, "preparing");
    await notifier.onStatusChanged(owner.restaurantId, order, "preparing");

    expect(fake.sent).toHaveLength(1);
    const count = await env.DB.prepare(
      "SELECT count(*) AS count FROM order_notifications WHERE restaurant_id = ? AND order_id = ?",
    )
      .bind(owner.restaurantId, order.id)
      .first<{ count: number }>();
    expect(count?.count).toBe(1);
  });
});

describe("whatsapp notices: history, retry and Avisar", () => {
  it("lists the history and retries by Meta", async () => {
    const { owner, product, fake } = await setup();
    await connect(owner);
    await saveTemplate(owner);
    const order = await createOrder(owner, product.id);
    await openWindow(owner.restaurantId);
    fake.failSend = true;
    await owner.client.patch(`/api/orders/${order.id}/status`, { status: "preparing" });

    const history = (await (await owner.client.get(`/api/orders/${order.id}/notifications`)).json()) as {
      notifications: { id: string; status: string; targetStatus: string }[];
    };
    expect(history.notifications).toHaveLength(1);
    expect(history.notifications[0]).toMatchObject({ status: "failed", targetStatus: "preparing" });
    const notificationId = history.notifications[0]!.id;

    fake.failSend = false;
    const retried = await owner.client.post(`/api/orders/${order.id}/notifications/${notificationId}/retry`, {});
    expect(retried.status).toBe(200);
    expect((await retried.json()) as object).toMatchObject({ status: "sent", channel: "text" });

    // Already sent: there is nothing to hand over.
    const opened = await owner.client.post(`/api/orders/${order.id}/notifications/open`, {});
    expect(opened.status).toBe(404);
    expect(await errorCode(opened)).toBe("NOTIFICATION_NOT_FOUND");
  });

  it("records when Avisar opened WhatsApp, never as sent, and stops offering it when the order moves on", async () => {
    const { owner, product } = await setup();
    const order = await createOrder(owner, product.id);
    expect((await owner.client.post(`/api/orders/${order.id}/notifications/open`, {})).status).toBe(404);
    await owner.client.patch(`/api/orders/${order.id}/status`, { status: "preparing" });

    for (let tap = 0; tap < 2; tap += 1) {
      const opened = await owner.client.post(`/api/orders/${order.id}/notifications/open`, {});
      expect(opened.status).toBe(200);
      expect((await opened.json()) as object).toMatchObject({ status: "pending_manual", openedAt: expect.any(Number) });
    }
    expect((await activeOrders(owner))[0]?.pendingNotice?.openedAt).toEqual(expect.any(Number));

    await owner.client.patch(`/api/orders/${order.id}/status`, { status: "ready" });
    expect((await activeOrders(owner))[0]?.pendingNotice).toMatchObject({
      body: expect.stringContaining("listo para retirar"),
      openedAt: null,
    });

    const stranger = await ownerWithRestaurant();
    expect((await stranger.client.post(`/api/orders/${order.id}/notifications/open`, {})).status).toBe(404);
  });
});

const bell = async (client: OwnerFixture["client"]) =>
  (await (await client.get("/api/notifications")).json()) as NotificationsResponse;

describe("the bell", () => {
  async function failedNotice() {
    const base = await setup();
    await connect(base.owner);
    const order = await createOrder(base.owner, base.product.id);
    await openWindow(base.owner.restaurantId);
    base.fake.failSend = true;
    await base.owner.client.patch(`/api/orders/${order.id}/status`, { status: "preparing" });
    return { ...base, order };
  }

  it("shows a failed notice until it is sent, and counts it as unread per user", async () => {
    const { owner, fake, order } = await failedNotice();
    const staff = await staffClient({ owner, permissions: ["orders.view", "orders.status"] });
    expect(await bell(owner.client)).toMatchObject({
      unread: 1,
      notifications: [{ type: "order_notice_failed", orderId: order.id, orderNumber: order.number, resolvedAt: null }],
    });

    const read = await owner.client.post("/api/notifications/read", {});
    expect(((await read.json()) as NotificationsResponse).unread).toBe(0);
    expect((await bell(owner.client)).unread).toBe(0);
    expect((await bell(staff.client)).unread).toBe(1);

    const [notice] = ((await (await owner.client.get(`/api/orders/${order.id}/notifications`)).json()) as {
      notifications: { id: string }[];
    }).notifications;
    // Failing again does not open a second one.
    await owner.client.post(`/api/orders/${order.id}/notifications/${notice!.id}/retry`, {});
    expect((await bell(staff.client)).notifications).toHaveLength(1);

    fake.failSend = false;
    await owner.client.post(`/api/orders/${order.id}/notifications/${notice!.id}/retry`, {});
    const after = await bell(staff.client);
    expect(after.unread).toBe(0);
    expect(after.notifications[0]?.resolvedAt).toEqual(expect.any(Number));
  });

  it("settles a failed notice when Avisar opens WhatsApp or the order moves on", async () => {
    const first = await failedNotice();
    await first.owner.client.post(`/api/orders/${first.order.id}/notifications/open`, {});
    expect((await bell(first.owner.client)).notifications[0]?.resolvedAt).toEqual(expect.any(Number));

    const second = await failedNotice();
    second.fake.failSend = false;
    await second.owner.client.patch(`/api/orders/${second.order.id}/status`, { status: "ready" });
    expect((await bell(second.owner.client)).unread).toBe(0);
  });

  it("filters by permission and by locale", async () => {
    const { owner } = await failedNotice();
    await notificationsServiceFor(env.DB).whatsappDisconnected(owner.restaurantId);
    expect((await bell(owner.client)).notifications).toHaveLength(2);

    const types = async (permissions: Parameters<typeof staffClient>[0]["permissions"]) => {
      const staff = await staffClient({ owner, permissions });
      return (await bell(staff.client)).notifications.map((notification) => notification.type);
    };
    expect(await types(["orders.view", "orders.status"])).toEqual(["order_notice_failed"]);
    expect(await types(["integrations.view", "integrations.edit"])).toEqual(["whatsapp_disconnected"]);
    expect(await types(["orders.view"])).toEqual([]);

    const other = await ownerWithRestaurant();
    expect((await bell(other.client)).notifications).toEqual([]);
  });

  it("deletes what is older than 30 days", async () => {
    const { owner } = await failedNotice();
    const service = notificationsServiceFor(env.DB);
    await service.deleteOld();
    expect((await bell(owner.client)).notifications).toHaveLength(1);
    await env.DB.prepare("UPDATE notifications SET created_at = ? WHERE restaurant_id = ?")
      .bind(Date.now() - 31 * 24 * 60 * 60 * 1000, owner.restaurantId)
      .run();
    await service.deleteOld();
    expect((await bell(owner.client)).notifications).toEqual([]);
  });
});
