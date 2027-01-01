import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { WhatsappQrEvent } from "@menucito/shared";
import { readConfig } from "../src/config.ts";
import { reconnectDelay } from "../src/connection.ts";
import { createEventSender } from "../src/events.ts";
import { createHttpServer } from "../src/server.ts";
import { signedHeaders, validSignature } from "../src/signature.ts";
import { openStore } from "../src/store.ts";
import { flush, setup } from "./helpers.ts";

const SECRET = "s".repeat(32);

describe("signature", () => {
  const request = { method: "POST", path: "/sessions/a/start", body: "{}" };
  const headers = signedHeaders(SECRET, "POST", "/sessions/a/start", "{}", 1_000_000);
  const signed = { ...request, timestamp: headers["x-qr-timestamp"], signature: headers["x-qr-signature"] };

  it("accepts its own and rejects changes, old requests and other secrets", () => {
    expect(validSignature(SECRET, signed, 1_000_000)).toBe(true);
    expect(validSignature(SECRET, { ...signed, path: "/sessions/b/start" }, 1_000_000)).toBe(false);
    expect(validSignature(SECRET, { ...signed, body: '{"a":1}' }, 1_000_000)).toBe(false);
    expect(validSignature(SECRET, signed, 1_000_000 + 5 * 60_000 + 1)).toBe(false);
    expect(validSignature("x".repeat(32), signed, 1_000_000)).toBe(false);
    expect(validSignature(SECRET, request, 1_000_000)).toBe(false);
  });

  // The API has the same vector in `whatsapp-qr.test.ts`: both sides must build the same signature.
  it("matches the API", () => {
    expect(headers["x-qr-signature"]).toMatchInlineSnapshot(`"2ebbbcfeb3b40e85ebfcbbdc4845d39563bb1082dbb28b94417929eb1dbe75f6"`);
  });
});

describe("http", () => {
  let close = () => {};
  afterEach(() => close());

  async function serve() {
    const t = setup();
    const server = createHttpServer(t.sessions, SECRET);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    close = () => server.close();
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = (method: string, path: string, data?: unknown) => {
      const body = data === undefined ? "" : JSON.stringify(data);
      return fetch(base + path, { method, body: body || undefined, headers: signedHeaders(SECRET, method, path, body) });
    };
    return { ...t, base, call };
  }

  it("only answers signed requests", async () => {
    const { base, call } = await serve();
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/sessions/a`)).status).toBe(401);
    const res = await call("GET", "/sessions/a");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ state: "idle" });
  });

  it("starts, queues and stops", async () => {
    const t = await serve();
    expect((await t.call("POST", "/sessions/a/messages", { jobId: "1", phone: "5491155551234", body: "hola" })).status).toBe(409);
    await t.link("a");
    expect((await t.call("POST", "/sessions/a/messages", { jobId: "1", phone: "5491155551234", body: "hola" })).status).toBe(202);
    expect((await t.call("POST", "/sessions/a/messages", { jobId: "1", phone: "+54", body: "hola" })).status).toBe(400);
    expect((await t.call("DELETE", "/sessions/a")).status).toBe(200);
    expect(t.connections[0]!.loggedOut).toBe(true);
  });

  it("never lets an id leave the data folder", async () => {
    const { call, connections } = await serve();
    expect((await call("POST", "/sessions/..%2Fqueue/start", {})).status).toBe(404);
    expect(connections).toHaveLength(0);
  });
});

describe("events", () => {
  const event = (type: "connected" | "inbound", at: number): WhatsappQrEvent => ({
    type,
    phone: "5491155551234",
    serverId: "local",
    restaurantId: "a",
    at,
  });

  it("keeps the order and retries until the API answers", async () => {
    const clock = { now: 1_000_000 };
    const store = openStore(":memory:");
    const received: string[] = [];
    let status = 0;
    const sender = createEventSender({
      store,
      now: () => clock.now,
      log: () => {},
      onReply: () => {},
      post: async ({ type }) => {
        if (status === 0) throw new Error("no answer");
        if (status === 200) received.push(type);
        return { status, reply: status === 200 ? { accepted: true } : null };
      },
    });
    sender.emit(event("connected", clock.now));
    sender.emit(event("inbound", clock.now));
    await flush();
    status = 503;
    clock.now += 1_000;
    await sender.flush();
    status = 200;
    await sender.flush();
    expect(received).toEqual([]);
    clock.now += 2_000;
    await sender.flush();
    expect(received).toEqual(["connected", "inbound"]);
    expect(store.nextEvent("a")).toBeNull();
  });

  it("drops an event the API refuses, so the next ones go out", async () => {
    const store = openStore(":memory:");
    const sender = createEventSender({
      store,
      now: () => 1_000,
      log: () => {},
      onReply: () => {},
      post: async () => ({ status: 422, reply: null }),
    });
    sender.emit(event("connected", 1_000));
    await flush();
    expect(store.nextEvent("a")).toBeNull();
  });
});

describe("reconnectDelay", () => {
  const base = { initiatedBy: "server", attempt: 1, paired: true, qrShown: false } as const;

  it("retries cuts, restarts at once after linking and stops when WhatsApp says no", () => {
    expect(reconnectDelay({ ...base, statusCode: 515 })).toBe(0);
    expect(reconnectDelay({ ...base, statusCode: 408 })).toBeGreaterThan(0);
    expect(reconnectDelay({ ...base, statusCode: 503 })).toBeGreaterThan(0);
    for (const statusCode of [401, 402, 403, 406, 411, 440]) {
      expect(reconnectDelay({ ...base, statusCode })).toBe(false);
    }
  });

  it("retries a new link only while no QR was shown", () => {
    const linking = { ...base, paired: false, statusCode: 408, initiatedBy: "transport" } as const;
    expect(reconnectDelay(linking)).toBe(1_500);
    expect(reconnectDelay({ ...linking, attempt: 4 })).toBe(false);
    expect(reconnectDelay({ ...linking, qrShown: true })).toBe(false);
  });
});

it("needs a long secret", () => {
  expect(() => readConfig({ WHATSAPP_QR_SECRET: "short" })).toThrow();
  expect(readConfig({ WHATSAPP_QR_SECRET: SECRET, API_URL: "https://x.test/" })).toMatchObject({
    apiUrl: "https://x.test",
    port: 8790,
    maxSessions: 10,
  });
});
