import { existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { flush, setup } from "./helpers.ts";

const message = (jobId: string, phone = "5491155551234") => ({ jobId, phone, body: `texto ${jobId}` });
const types = (events: { type: string }[]) => events.map(({ type }) => type);

describe("linking", () => {
  it("shows the QR, then reports the number once linked", async () => {
    const t = setup();
    expect((await t.sessions.start("a")).state).toBe("starting");
    t.last().options.handlers.onQr("2@abc");
    // Drawing the image takes longer on a busy machine.
    await vi.waitFor(() => expect(t.sessions.view("a").state).toBe("qr"));
    const view = t.sessions.view("a");
    expect(view).toMatchObject({ state: "qr", code: null, expiresAt: t.clock.now + 60_000 });
    expect(view.qr).toMatch(/^data:image\/png;base64,/);

    t.last().paired = true;
    t.last().options.handlers.onPaired();
    expect(t.sessions.view("a")).toMatchObject({ state: "pairing", qr: null });
    t.last().options.handlers.onClose({ statusCode: 515, willRetry: true, paired: true });
    t.last().options.handlers.onOpen("5491155550000");
    expect(t.sessions.view("a").state).toBe("connected");
    expect(t.events).toEqual([
      { type: "connected", phone: "5491155550000", serverId: "local", restaurantId: "a", at: t.clock.now },
    ]);
  });

  it("links by code without showing the QR", async () => {
    const t = setup();
    await t.sessions.start("a", "5491155550000");
    t.last().options.handlers.onQr("2@abc");
    await flush();
    expect(t.sessions.view("a")).toMatchObject({ state: "code", code: "ABCD1234", qr: null });
  });

  it("tells when WhatsApp refuses the code", async () => {
    const t = setup();
    await t.sessions.start("a", "5491155550000");
    t.last().code = async () => Promise.reject(new Error("rate-overlimit"));
    t.last().options.handlers.onQr("2@abc");
    await flush();
    expect(t.sessions.view("a")).toMatchObject({ state: "stopped", error: "code_refused" });
    expect(t.last().closed).toBe(true);
  });

  it("stops when nobody scans, without reporting a disconnection", async () => {
    const t = setup();
    await t.sessions.start("a");
    t.last().options.handlers.onQr("2@abc");
    await vi.waitFor(() => expect(t.sessions.view("a").state).toBe("qr"));
    t.last().options.handlers.onClose({ statusCode: 408, willRetry: false, paired: false });
    await flush();
    expect(t.sessions.view("a")).toMatchObject({ state: "stopped", error: "expired" });
    expect(t.events).toEqual([]);
    expect(existsSync(t.last().options.dbPath)).toBe(false);
  });

  it("stops asking for QRs when the dialog was closed", async () => {
    const t = setup();
    await t.sessions.start("a");
    await t.advance(60_000);
    t.sessions.view("a");
    await t.advance(60_000);
    expect(t.last().closed).toBe(false);
    await t.advance(60_000);
    expect(t.last().closed).toBe(true);
  });

  it("refuses a new local when it is full", async () => {
    const t = setup({ maxSessions: 1 });
    await t.sessions.start("a");
    await expect(t.sessions.start("b")).rejects.toThrow("FULL");
  });

  it("unlinks the device when the API refuses the number", async () => {
    const t = setup();
    const connection = await t.link("a");
    t.sessions.onReply(t.events[0]!, { accepted: false, reason: "in_use" });
    await flush();
    expect(connection.loggedOut).toBe(true);
    expect(t.sessions.view("a")).toMatchObject({ state: "stopped", error: "in_use" });
  });
});

describe("disconnections", () => {
  it("reports a network cut only after two minutes, and the reconnection once", async () => {
    const t = setup();
    const { options } = await t.link("a");
    options.handlers.onClose({ statusCode: 408, willRetry: true, paired: true });
    await t.advance(60_000);
    expect(types(t.events)).toEqual(["connected"]);
    await t.advance(61_000);
    await t.advance(10_000);
    expect(t.events.at(-1)).toMatchObject({ type: "disconnected", reason: "network" });
    options.handlers.onOpen("5491155550000");
    expect(types(t.events)).toEqual(["connected", "disconnected", "connected"]);
  });

  it("says nothing about a short cut", async () => {
    const t = setup();
    const { options } = await t.link("a");
    options.handlers.onClose({ statusCode: 428, willRetry: true, paired: true });
    await t.advance(5_000);
    options.handlers.onOpen("5491155550000");
    expect(types(t.events)).toEqual(["connected"]);
  });

  it("deletes the session when the device was removed from the phone", async () => {
    const t = setup();
    const { options } = await t.link("a");
    options.handlers.onClose({ statusCode: 401, willRetry: false, paired: true });
    await flush();
    expect(t.events.at(-1)).toMatchObject({ type: "disconnected", reason: "logged_out" });
    expect(existsSync(options.dbPath)).toBe(false);
    expect((await t.sessions.start("a")).state).toBe("starting");
  });

  it("keeps the session when another process took it", async () => {
    const t = setup();
    const { options } = await t.link("a");
    options.handlers.onClose({ statusCode: 440, willRetry: false, paired: true });
    await flush();
    expect(t.events.at(-1)).toMatchObject({ type: "disconnected", reason: "replaced" });
    expect(existsSync(options.dbPath)).toBe(true);
  });

  it("stops sending when WhatsApp restricts the number", async () => {
    const t = setup();
    const { options, sent } = await t.link("a");
    t.sessions.enqueue("a", message("1"));
    options.handlers.onClose({ statusCode: 403, willRetry: false, paired: true });
    expect(types(t.events)).toEqual(["connected", "message_status", "restricted"]);
    expect(t.events[1]).toMatchObject({ jobId: "1", status: "expired" });
    await t.advance(10_000);
    expect(sent).toEqual([]);
    expect(() => t.sessions.enqueue("a", message("2"))).toThrow("NOT_CONNECTED");
  });

  it("sends again when a temporary block ends", async () => {
    const t = setup();
    const { options } = await t.link("a");
    options.handlers.onTimeLock(true, t.clock.now + 30_000);
    options.handlers.onTimeLock(true, t.clock.now + 30_000);
    expect(types(t.events)).toEqual(["connected", "restricted"]);
    await t.advance(31_000);
    expect(types(t.events)).toEqual(["connected", "restricted", "connected"]);
    t.sessions.enqueue("a", message("1"));
  });
});

describe("messages", () => {
  it("sends one at a time, never more than 20 a minute", async () => {
    const t = setup();
    const { sent } = await t.link("a");
    for (let index = 0; index < 30; index++) t.sessions.enqueue("a", message(String(index)));
    for (let second = 0; second < 60; second++) {
      t.clock.now += 1_000;
      await t.sessions.tick();
    }
    expect(sent).toHaveLength(20);
    expect(sent.slice(0, 2).map(({ body }) => body)).toEqual(["texto 0", "texto 1"]);
  });

  it("ignores a repeated request and reports each status", async () => {
    const t = setup();
    const { sent, options } = await t.link("a");
    t.sessions.enqueue("a", message("1"));
    t.sessions.enqueue("a", message("1"));
    await t.advance(1_000);
    await t.advance(5_000);
    expect(sent).toHaveLength(1);
    options.handlers.onAck(sent[0]!.waId, "sent", null);
    options.handlers.onAck(sent[0]!.waId, "read", null);
    expect(t.events.slice(1)).toMatchObject([
      { jobId: "1", status: "sent" },
      { jobId: "1", status: "read" },
    ]);
    await t.advance(120_000);
    expect(t.events).toHaveLength(3);
  });

  it("does not lose an acknowledgement that arrives before the send returns", async () => {
    const t = setup();
    const connection = await t.link("a");
    connection.send = async () => {
      connection.options.handlers.onAck(connection.sent[0]!.waId, "sent", null);
      return true;
    };
    t.sessions.enqueue("a", message("1"));
    await t.advance(1_000);
    await t.advance(120_000);
    expect(t.events.slice(1)).toMatchObject([{ status: "sent" }]);
  });

  it("reports a phone without WhatsApp", async () => {
    const t = setup();
    (await t.link("a")).send = async () => false;
    t.sessions.enqueue("a", message("1"));
    await t.advance(1_000);
    expect(t.events.at(-1)).toMatchObject({ status: "failed", errorCode: "NOT_ON_WHATSAPP" });
  });

  it("never sends again what it cannot confirm", async () => {
    const t = setup();
    const connection = await t.link("a");
    connection.send = async () => Promise.reject(new Error("closed"));
    t.sessions.enqueue("a", message("1"));
    await t.advance(1_000);
    expect(t.events.at(-1)).toMatchObject({ jobId: "1", status: "unknown" });
    connection.send = async () => true;
    t.sessions.enqueue("a", message("2"));
    await t.advance(5_000);
    expect(connection.sent).toHaveLength(2);
    await t.advance(61_000);
    expect(t.events.at(-1)).toMatchObject({ jobId: "2", status: "unknown" });
  });

  it("drops a message that waited more than ten minutes", async () => {
    const t = setup();
    const { options, sent } = await t.link("a");
    options.handlers.onClose({ statusCode: 408, willRetry: true, paired: true });
    t.sessions.enqueue("a", message("1"));
    // Before the two-minute report the queue is kept, after it everything is left to a person.
    await t.advance(121_000);
    expect(t.events.filter(({ type }) => type === "message_status")).toMatchObject([{ jobId: "1", status: "expired" }]);
    options.handlers.onOpen("5491155550000");
    await t.advance(10_000);
    expect(sent).toEqual([]);
  });

  it("after a restart reconnects, sends what waited and does not repeat what was being sent", async () => {
    const before = setup();
    const connection = await before.link("a");
    before.sessions.enqueue("a", message("1"));
    before.sessions.enqueue("a", message("2"));
    connection.send = () => new Promise(() => {});
    before.clock.now += 1_000;
    void before.sessions.tick();
    before.store.close();

    const after = setup({ dataDir: before.dataDir });
    after.pairedFiles.add(connection.options.dbPath);
    await after.sessions.restore();
    expect(after.events).toMatchObject([{ type: "message_status", jobId: "1", status: "unknown" }]);
    after.last().options.handlers.onOpen("5491155550000");
    after.clock.now = before.clock.now;
    await after.advance(1_000);
    expect(after.last().sent.map(({ body }) => body)).toEqual(["texto 2"]);
  });
});

describe("inbound", () => {
  it("joins several messages in one event and pauses for a known customer", async () => {
    const t = setup();
    const { options } = await t.link("a");
    options.handlers.onInbound("5491155551234", t.clock.now);
    options.handlers.onInbound("5491155551234", t.clock.now + 2_000);
    await t.advance(5_000);
    const event = t.events.at(-1)!;
    expect(t.events).toHaveLength(2);
    expect(event).toEqual({
      type: "inbound",
      phone: "5491155551234",
      serverId: "local",
      restaurantId: "a",
      at: t.clock.now - 3_000,
    });
    t.sessions.onReply(event, { accepted: true, recorded: true });
    options.handlers.onInbound("5491155551234", t.clock.now);
    await t.advance(6_000);
    expect(t.events).toHaveLength(2);
    await t.advance(600_000);
    options.handlers.onInbound("5491155551234", t.clock.now);
    await t.advance(6_000);
    expect(t.events).toHaveLength(3);
  });

  it("keeps listening to a phone that is not a customer yet", async () => {
    const t = setup();
    const { options } = await t.link("a");
    options.handlers.onInbound("5491155551234", t.clock.now);
    await t.advance(5_000);
    t.sessions.onReply(t.events.at(-1)!, { accepted: true, recorded: false });
    options.handlers.onInbound("5491155551234", t.clock.now);
    await t.advance(5_000);
    expect(t.events).toHaveLength(3);
  });
});

it("stop removes the device, the files and what was waiting", async () => {
  const t = setup();
  const connection = await t.link("a");
  t.sessions.enqueue("a", message("1"));
  await t.sessions.stop("a");
  expect(connection.loggedOut).toBe(true);
  expect(existsSync(connection.options.dbPath)).toBe(false);
  expect(t.store.nextQueued("a")).toBeNull();
  expect(t.sessions.view("a").state).toBe("idle");
});
