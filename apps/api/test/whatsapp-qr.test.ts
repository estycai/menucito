import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type NotificationsResponse,
  type OrderDetail,
  type OrderSummary,
  type WhatsappIntegration,
  type WhatsappNoticeConfig,
  type WhatsappQrEvent,
  type WhatsappQrEventReply,
  type WhatsappQrLink,
  type WhatsappQrMessageRequest,
  type WhatsappQrStatus,
} from "@menucito/shared";
import type { Env } from "../src/env";
import { WhatsappQrServerError } from "../src/services/errors";
import type { WhatsappClient } from "../src/whatsapp/graph";
import type { WhatsappQrClient } from "../src/whatsapp/qr-client";
import { signedQrHeaders, validQrSignature } from "../src/whatsapp/qr-signature";
import { Client, errorCode, ownerWithRestaurant, setAccountPlan, staffClient, unique, type OwnerFixture } from "./helpers";

const SECRET = "s".repeat(32);
const EVENTS = "/api/webhooks/whatsapp-qr";
const CUSTOMER = "5491155551234";
const LINK: WhatsappQrLink = { state: "qr", qr: "data:image/png;base64,AA==", code: null, expiresAt: 1, error: null };

let phoneSequence = 10_000_000 + Math.floor(Math.random() * 40_000_000);
const newPhone = () => `54911${phoneSequence++}`;

function fakeServer() {
  const fake = {
    started: [] as (string | undefined)[],
    stopped: [] as string[],
    sent: [] as WhatsappQrMessageRequest[],
    accepts: true,
    down: false,
  };
  const client: WhatsappQrClient = {
    start: async (_server, _id, phone) => {
        fake.started.push(phone);
        return LINK;
      },
      view: async () => LINK,
      stop: async (_server, id) => {
        if (fake.down) throw new WhatsappQrServerError();
        fake.stopped.push(id);
      },
      send: async (_server, _id, message) => {
        if (fake.down) throw new WhatsappQrServerError();
        fake.sent.push(message);
        return fake.accepts;
      },
  };
  return Object.assign(fake, { client });
}

const metaClient = (displayPhone: string) => {
  const calls = { unsubscribed: 0 };
  const client: WhatsappClient = {
    exchangeCode: async () => ({ accessToken: "meta-token", expiresAt: null }),
    subscribeApp: async () => {},
    unsubscribeApp: async () => {
      calls.unsubscribed += 1;
    },
    firstPhoneNumberId: async () => "phone",
    phoneProfile: async () => ({ displayPhone, displayName: "Lo de Marta", onBusinessApp: true, registered: true }),
    registerPhone: async () => {},
    businessVerified: async () => true,
    sendText: async () => ({ messageId: "wamid" }),
  };
  return { client, calls };
};

async function setup({ capacity = 100_000, serverId = "local", meta }: { capacity?: number; serverId?: string; meta?: WhatsappClient } = {}) {
  const server = fakeServer();
  const bindings: Partial<Env> = {
    WHATSAPP_QR_SERVERS: JSON.stringify([{ id: serverId, url: "http://qr.test", capacity }]),
    WHATSAPP_QR_SECRET: SECRET,
    WHATSAPP_QR_CLIENT: server.client,
    ...(meta && {
      META_APP_ID: "app-id",
      META_APP_SECRET: "app-secret",
      WHATSAPP_TOKEN_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      WHATSAPP_CLIENT: meta,
    }),
  };
  const owner = await ownerWithRestaurant({ bindings });
  return { owner, server, bindings };
}

type EventBody = WhatsappQrEvent extends infer E ? (E extends WhatsappQrEvent ? Omit<E, "serverId" | "restaurantId" | "at"> : never) : never;

async function report(
  { owner, bindings }: { owner: OwnerFixture; bindings: Partial<Env> },
  body: EventBody,
  { serverId = "local", at = Date.now() } = {},
): Promise<WhatsappQrEventReply> {
  const raw = JSON.stringify({ ...body, serverId, at, restaurantId: owner.restaurantId });
  const res = await new Client(bindings).request(EVENTS, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await signedQrHeaders(SECRET, "POST", EVENTS, raw)) },
    body: raw,
  });
  expect(res.status).toBe(200);
  return res.json();
}

async function link(t: Awaited<ReturnType<typeof setup>>, phone = newPhone()) {
  expect((await t.owner.client.post("/api/integrations/whatsapp/qr", {})).status).toBe(200);
  expect(await report(t, { type: "connected", phone })).toEqual({ accepted: true });
  return phone;
}

const integration = async (owner: OwnerFixture) =>
  (await (await owner.client.get("/api/integrations/whatsapp")).json()) as WhatsappIntegration;
const config = async (owner: OwnerFixture) =>
  (await (await owner.client.get("/api/orders/whatsapp-config")).json()) as WhatsappNoticeConfig;
const bell = async (owner: OwnerFixture) =>
  ((await (await owner.client.get("/api/notifications")).json()) as NotificationsResponse).notifications.map(
    ({ type, resolvedAt }) => [type, resolvedAt !== null],
  );

async function createOrder(owner: OwnerFixture, consent = true): Promise<OrderDetail> {
  const category = (await (await owner.client.post("/api/categories", { name: `Burgers ${unique()}` })).json()) as { id: string };
  const product = (await (
    await owner.client.post("/api/products", { categoryId: category.id, name: "Hamburguesa", priceCents: 900_000, available: true })
  ).json()) as { id: string };
  const res = await owner.client.post("/api/orders", {
    items: [{ productId: product.id, quantity: 1 }],
    customer: { name: "Juan Pérez", phone: "11 5555-1234" },
    fulfillment: "takeaway",
    paymentMethod: "cash",
    source: "local",
    whatsappConsent: consent,
    clientOrderId: crypto.randomUUID(),
    expectedTotalCents: 900_000,
  });
  expect(res.status).toBe(201);
  return res.json();
}

const move = async (owner: OwnerFixture, order: OrderDetail, status = "preparing") =>
  expect((await owner.client.patch(`/api/orders/${order.id}/status`, { status })).status).toBe(200);
const notice = (orderId: string) =>
  env.DB.prepare("SELECT status, channel, wa_message_id, error_message FROM order_notifications WHERE order_id = ?")
    .bind(orderId)
    .first<{ status: string; channel: string; wa_message_id: string; error_message: string | null }>();
const boardNotice = async (owner: OwnerFixture, id: string) =>
  ((await (await owner.client.get("/api/orders?status=active")).json()) as { orders: OrderSummary[] }).orders.find(
    (order) => order.id === id,
  )?.pendingNotice;

/** A connected local with an order whose customer wrote a moment ago. */
async function readyToSend() {
  const t = await setup();
  await link(t);
  const order = await createOrder(t.owner);
  expect(await report(t, { type: "inbound", phone: CUSTOMER })).toEqual({ accepted: true, recorded: true });
  return { ...t, order };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("signature", () => {
  it("matches the one of apps/whatsapp", async () => {
    const headers = await signedQrHeaders(SECRET, "POST", "/sessions/a/start", "{}", 1_000_000);
    expect(headers["x-qr-signature"]).toBe("2ebbbcfeb3b40e85ebfcbbdc4845d39563bb1082dbb28b94417929eb1dbe75f6");
    const signed = {
      method: "POST",
      path: "/sessions/a/start",
      body: "{}",
      timestamp: headers["x-qr-timestamp"],
      signature: headers["x-qr-signature"],
    };
    expect(await validQrSignature(SECRET, signed, 1_000_000)).toBe(true);
    expect(await validQrSignature(SECRET, { ...signed, body: "{ }" }, 1_000_000)).toBe(false);
    expect(await validQrSignature(SECRET, signed, 1_000_000 + 5 * 60_000 + 1)).toBe(false);
  });

  it("refuses unsigned, stale and malformed events", async () => {
    const t = await setup();
    const client = new Client(t.bindings);
    const post = async (raw: string, headers: Record<string, string>) =>
      (await client.request(EVENTS, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: raw })).status;
    expect(await post("{}", {})).toBe(401);
    expect(await post("{}", await signedQrHeaders(SECRET, "POST", EVENTS, "{}", Date.now() - 10 * 60_000))).toBe(401);
    expect(await post("{}", await signedQrHeaders(SECRET, "POST", EVENTS, "{}"))).toBe(422);
    expect((await new Client().request(EVENTS, { method: "POST", body: "{}" })).status).toBe(503);
  });
});

describe("linking", () => {
  it("is hidden without a server", async () => {
    const owner = await ownerWithRestaurant();
    const res = await owner.client.post("/api/integrations/whatsapp/qr", {});
    expect(res.status).toBe(503);
    expect(await errorCode(res)).toBe("WHATSAPP_QR_UNAVAILABLE");
  });

  it("returns the QR without caching it and links by code with a phone", async () => {
    const { owner, server } = await setup();
    const res = await owner.client.post("/api/integrations/whatsapp/qr", {});
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as WhatsappQrStatus;
    expect(body).toMatchObject({ session: { status: "linking", phone: null }, link: { state: "qr" } });
    expect(JSON.stringify(await integration(owner))).not.toContain("base64");

    await owner.client.post("/api/integrations/whatsapp/qr", { phone: "11 5555-0000" });
    expect(server.started).toEqual([undefined, "5491155550000"]);
    expect((await owner.client.post("/api/integrations/whatsapp/qr", { phone: "123" })).status).toBe(422);
  });

  it("the linked number becomes the local's WhatsApp, and a reconnection respects a later change", async () => {
    const t = await setup();
    const phone = await link(t);
    expect(await integration(t.owner)).toMatchObject({
      metaAvailable: false,
      qrAvailable: true,
      localWhatsapp: phone,
      qrSession: { status: "connected", phone, autoSend: true },
    });
    await env.DB.prepare("UPDATE restaurants SET whatsapp = '5491100000001' WHERE id = ?").bind(t.owner.restaurantId).run();
    await report(t, { type: "connected", phone });
    expect((await integration(t.owner)).localWhatsapp).toBe("5491100000001");
    expect((await t.owner.client.post("/api/integrations/whatsapp/use-as-local", {})).status).toBe(200);
    expect((await integration(t.owner)).localWhatsapp).toBe(phone);
  });

  it("refuses a number connected in another local", async () => {
    const phone = await link(await setup());
    const other = await setup();
    await other.owner.client.post("/api/integrations/whatsapp/qr", {});
    expect(await report(other, { type: "connected", phone })).toEqual({ accepted: false, reason: "in_use" });
    expect((await integration(other.owner)).qrSession?.status).toBe("linking");
  });

  it("answers 503 when no server has room", async () => {
    const serverId = `full-${unique()}`;
    const first = await setup({ capacity: 1, serverId });
    await first.owner.client.post("/api/integrations/whatsapp/qr", {});
    const second = await setup({ capacity: 1, serverId });
    const res = await second.owner.client.post("/api/integrations/whatsapp/qr", {});
    expect(res.status).toBe(503);
    expect(await errorCode(res)).toBe("WHATSAPP_QR_FULL");
  });

  it("needs integrations.edit and the plan", async () => {
    const { owner, bindings } = await setup();
    const viewer = await staffClient({ owner, permissions: ["integrations.view"], bindings });
    expect((await viewer.client.get("/api/integrations/whatsapp/qr")).status).toBe(403);
    await setAccountPlan(owner.restaurantId, "free");
    expect((await owner.client.post("/api/integrations/whatsapp/qr", {})).status).toBe(403);
  });
});

describe("one provider at a time", () => {
  it("drops Meta once the QR works, not before", async () => {
    const meta = metaClient(newPhone());
    const t = await setup({ meta: meta.client });
    const connectMeta = () =>
      t.owner.client.post("/api/integrations/whatsapp/connect", { code: "c", wabaId: unique(), phoneNumberId: unique() });
    expect((await connectMeta()).status).toBe(201);
    await t.owner.client.post("/api/integrations/whatsapp/qr", {});
    expect((await integration(t.owner)).connection?.status).toBe("connected");
    await report(t, { type: "connected", phone: newPhone() });
    expect(await integration(t.owner)).toMatchObject({
      connection: { status: "disconnected" },
      qrSession: { status: "connected" },
    });
    expect(meta.calls.unsubscribed).toBe(1);

    expect((await connectMeta()).status).toBe(201);
    expect(await integration(t.owner)).toMatchObject({ connection: { status: "connected" }, qrSession: null });
    expect(t.server.stopped).toEqual([t.owner.restaurantId]);
  });

  it("Meta also refuses a number linked by QR in another local", async () => {
    const phone = await link(await setup());
    const { owner } = await setup({ meta: metaClient(phone).client });
    const res = await owner.client.post("/api/integrations/whatsapp/connect", { code: "c", wabaId: unique(), phoneNumberId: unique() });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("WHATSAPP_PHONE_IN_USE");
  });
});

describe("disconnections", () => {
  it("shows why, warns in the bell and settles it on reconnection", async () => {
    const t = await setup();
    const phone = await link(t);
    await report(t, { type: "disconnected", reason: "network" });
    await report(t, { type: "disconnected", reason: "logged_out" });
    expect((await integration(t.owner)).qrSession).toMatchObject({
      status: "disconnected",
      statusDetail: expect.stringContaining("desde el celular"),
    });
    expect(await config(t.owner)).toMatchObject({ connected: false, disconnected: true });
    expect(await bell(t.owner)).toEqual([["whatsapp_disconnected", false]]);
    await report(t, { type: "connected", phone });
    expect(await bell(t.owner)).toEqual([["whatsapp_disconnected", true]]);
    expect(await config(t.owner)).toMatchObject({ connected: true, disconnected: false });
  });

  it("a restriction says who can lift it", async () => {
    const t = await setup();
    await link(t);
    await report(t, { type: "restricted" });
    expect((await integration(t.owner)).qrSession?.status).toBe("restricted");
    expect(await config(t.owner)).toMatchObject({ connected: false, disconnected: true });
  });

  it("disconnecting on purpose warns nobody, and the server unlinks later if it was down", async () => {
    const t = await setup();
    const phone = await link(t);
    t.server.down = true;
    expect((await t.owner.client.delete("/api/integrations/whatsapp/qr")).status).toBe(200);
    expect((await integration(t.owner)).qrSession).toBeNull();
    expect(await bell(t.owner)).toEqual([]);
    expect(await config(t.owner)).toMatchObject({ connected: false, disconnected: false });
    expect(await report(t, { type: "connected", phone })).toEqual({ accepted: false, reason: "gone" });
  });

  it("ignores a server that no longer has the local", async () => {
    const t = await setup();
    await link(t);
    expect(await report(t, { type: "restricted" }, { serverId: "old" })).toEqual({ accepted: false, reason: "gone" });
    expect((await integration(t.owner)).qrSession?.status).toBe("connected");
  });
});

describe("notices", () => {
  it("sends by itself and follows the message, never backwards", async () => {
    const t = await readyToSend();
    await move(t.owner, t.order);
    expect(t.server.sent).toHaveLength(1);
    const { jobId, phone, body } = t.server.sent[0]!;
    expect(phone).toBe(CUSTOMER);
    expect(body).toContain("Juan Pérez");
    expect(await notice(t.order.id)).toMatchObject({ status: "sending", channel: "text", wa_message_id: jobId });
    expect(await boardNotice(t.owner, t.order.id)).toBeNull();

    await report(t, { type: "message_status", jobId, status: "read", errorCode: null });
    await report(t, { type: "message_status", jobId, status: "sent", errorCode: null });
    await report(t, { type: "message_status", jobId, status: "unknown", errorCode: null });
    expect((await notice(t.order.id))?.status).toBe("read");
  });

  it("sends without waiting for the customer to write, but never without the permission or the switch", async () => {
    const t = await setup();
    await link(t);
    const cold = await createOrder(t.owner);
    await move(t.owner, cold);
    expect(await notice(cold.id)).toMatchObject({ status: "sending", channel: "text" });
    expect(await config(t.owner)).toMatchObject({ needsRecentMessage: false });

    await env.DB.prepare("UPDATE customers SET whatsapp_opt_in_at = NULL WHERE restaurant_id = ?")
      .bind(t.owner.restaurantId)
      .run();
    const notAllowed = await createOrder(t.owner, false);
    await move(t.owner, notAllowed);
    expect(await notice(notAllowed.id)).toMatchObject({ status: "pending_manual", channel: "manual" });

    expect((await t.owner.client.patch("/api/integrations/whatsapp/qr", { autoSend: false })).status).toBe(200);
    const off = await createOrder(t.owner);
    await move(t.owner, off);
    expect((await notice(off.id))?.status).toBe("pending_manual");
    expect(t.server.sent).toHaveLength(1);
  });

  it("an expired message is left for a person, and a late confirmation still counts", async () => {
    const t = await readyToSend();
    await move(t.owner, t.order);
    const { jobId } = t.server.sent[0]!;
    await report(t, { type: "message_status", jobId, status: "expired", errorCode: null });
    expect(await boardNotice(t.owner, t.order.id)).toMatchObject({ status: "pending_manual" });
    await report(t, { type: "message_status", jobId, status: "sent", errorCode: null });
    expect(await notice(t.order.id)).toMatchObject({ status: "sent", channel: "text" });
  });

  it("a failure says why, rings the bell and can be retried as a new message", async () => {
    const t = await readyToSend();
    await move(t.owner, t.order);
    const { jobId } = t.server.sent[0]!;
    await report(t, { type: "message_status", jobId, status: "failed", errorCode: "NOT_ON_WHATSAPP" });
    expect(await notice(t.order.id)).toMatchObject({ status: "failed", error_message: "Ese teléfono no tiene WhatsApp." });
    expect(await bell(t.owner)).toEqual([["order_notice_failed", false]]);

    const list = (await (await t.owner.client.get(`/api/orders/${t.order.id}/notifications`)).json()) as {
      notifications: { id: string }[];
    };
    const retry = await t.owner.client.post(`/api/orders/${t.order.id}/notifications/${list.notifications[0]!.id}/retry`, {});
    expect(retry.status).toBe(200);
    expect(t.server.sent).toHaveLength(2);
    expect(t.server.sent[1]!.jobId).not.toBe(jobId);
    // The first attempt no longer changes the notice.
    await report(t, { type: "message_status", jobId, status: "read", errorCode: null });
    expect((await notice(t.order.id))?.status).toBe("sending");
  });

  it("offers Avisar and rings the bell when the server does not answer", async () => {
    const t = await readyToSend();
    t.server.down = true;
    await move(t.owner, t.order);
    expect(await boardNotice(t.owner, t.order.id)).toMatchObject({ status: "pending_manual" });
    expect(await bell(t.owner)).toEqual([["whatsapp_disconnected", false]]);
  });

  it("offers Avisar when the server does not have the number connected", async () => {
    const t = await readyToSend();
    t.server.accepts = false;
    await move(t.owner, t.order);
    expect((await notice(t.order.id))?.status).toBe("pending_manual");
  });

  it("offers Avisar when nobody says how the message ended", async () => {
    const t = await readyToSend();
    await move(t.owner, t.order);
    await env.DB.prepare("UPDATE order_notifications SET updated_at = ? WHERE order_id = ?")
      .bind(Date.now() - 13 * 60_000, t.order.id)
      .run();
    expect(await boardNotice(t.owner, t.order.id)).toMatchObject({ status: "pending_manual" });
    expect((await t.owner.client.post(`/api/orders/${t.order.id}/notifications/open`, {})).status).toBe(200);
  });

  it("does not store anything of someone who is not a customer", async () => {
    const t = await setup();
    await link(t);
    expect(await report(t, { type: "inbound", phone: "5491199998888" })).toEqual({ accepted: true, recorded: false });
  });
});
