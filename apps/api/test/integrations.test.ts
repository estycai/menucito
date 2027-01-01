import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { decryptToken } from "../src/whatsapp/crypto";
import { WhatsappApiError, type WhatsappClient } from "../src/whatsapp/graph";
import { errorCode, ownerWithRestaurant, staffClient, unique, type OwnerFixture } from "./helpers";

const TOKEN_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

function fakeClient() {
  const calls = { subscribe: 0, unsubscribe: 0, registered: [] as { phoneNumberId: string; pin: string }[] };
  const client: WhatsappClient = {
    exchangeCode: async () => ({ accessToken: "meta-token", expiresAt: null }),
    subscribeApp: async () => {
      calls.subscribe += 1;
    },
    unsubscribeApp: async () => {
      calls.unsubscribe += 1;
    },
    firstPhoneNumberId: async () => "phone-from-waba",
    phoneProfile: async () => ({
      displayPhone: "5491100000000",
      displayName: "Lo de Marta",
      onBusinessApp: true,
      registered: true,
    }),
    registerPhone: async (phoneNumberId, _token, pin) => {
      calls.registered.push({ phoneNumberId, pin });
    },
    businessVerified: async () => true,
    sendText: async () => ({ messageId: "wamid-1" }),
  };
  return { client, calls };
}

const bindings = (client: WhatsappClient): Partial<Env> => ({
  META_APP_ID: "app-id",
  META_APP_SECRET: "app-secret",
  META_ES_CONFIG_ID: "config-id",
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: "verify-token",
  WHATSAPP_TOKEN_KEY: TOKEN_KEY,
  WHATSAPP_CLIENT: client,
});

async function connect(owner: OwnerFixture, phoneNumberId = `phone-${unique()}`) {
  return owner.client.post("/api/integrations/whatsapp/connect", {
    code: `code-${unique()}`,
    wabaId: `waba-${unique()}`,
    phoneNumberId,
  });
}

describe("GET /api/integrations/whatsapp", () => {
  it("answers 503 WHATSAPP_UNAVAILABLE without a Meta app", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const owner = await ownerWithRestaurant();
    const res = await owner.client.get("/api/integrations/whatsapp");
    expect(res.status).toBe(503);
    expect(await errorCode(res)).toBe("WHATSAPP_UNAVAILABLE");
  });

  it("starts without a connection and zero notices", async () => {
    const { client } = fakeClient();
    const owner = await ownerWithRestaurant({ bindings: bindings(client) });
    const res = await owner.client.get("/api/integrations/whatsapp");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      metaAvailable: true,
      qrAvailable: false,
      connection: null,
      qrSession: null,
      stats: { sent: 0, free: 0, failed: 0 },
      localWhatsapp: "5491112345678",
    });
  });
});

async function localWhatsapp(restaurantId: string) {
  const row = await env.DB.prepare("SELECT whatsapp FROM restaurants WHERE id = ?")
    .bind(restaurantId)
    .first<{ whatsapp: string }>();
  return row?.whatsapp;
}

describe("the connected number and the local's WhatsApp", () => {
  it("makes an Argentine connected number the local's WhatsApp", async () => {
    const fake = fakeClient();
    const owner = await ownerWithRestaurant({ bindings: bindings(fake.client) });
    expect((await connect(owner)).status).toBe(201);
    expect(await localWhatsapp(owner.restaurantId)).toBe("5491100000000");
    const res = await owner.client.get("/api/integrations/whatsapp");
    expect(((await res.json()) as { localWhatsapp: string }).localWhatsapp).toBe("5491100000000");
  });

  it("keeps the local's WhatsApp with a foreign number until the local chooses to use it", async () => {
    const fake = fakeClient();
    fake.client.phoneProfile = async () => ({
      displayPhone: "15556478308",
      displayName: "Test Number",
      onBusinessApp: false,
      registered: true,
    });
    const owner = await ownerWithRestaurant({ bindings: bindings(fake.client) });
    expect((await connect(owner)).status).toBe(201);
    expect(await localWhatsapp(owner.restaurantId)).toBe("5491112345678");

    const res = await owner.client.post("/api/integrations/whatsapp/use-as-local", {});
    expect(res.status).toBe(200);
    expect(await localWhatsapp(owner.restaurantId)).toBe("15556478308");
  });

  it("uses the connected number as the local's WhatsApp on request", async () => {
    const fake = fakeClient();
    const owner = await ownerWithRestaurant({ bindings: bindings(fake.client) });
    expect((await connect(owner)).status).toBe(201);
    // A connection made before the sync existed, with another local number.
    await env.DB.prepare("UPDATE restaurants SET whatsapp = '5491187654321' WHERE id = ?").bind(owner.restaurantId).run();

    const res = await owner.client.post("/api/integrations/whatsapp/use-as-local", {});
    expect(res.status).toBe(200);
    expect(((await res.json()) as { localWhatsapp: string }).localWhatsapp).toBe("5491100000000");
    expect(await localWhatsapp(owner.restaurantId)).toBe("5491100000000");
  });

  it("answers WHATSAPP_ERROR when nothing is connected", async () => {
    const fake = fakeClient();
    const owner = await ownerWithRestaurant({ bindings: bindings(fake.client) });
    const res = await owner.client.post("/api/integrations/whatsapp/use-as-local", {});
    expect(await errorCode(res)).toBe("WHATSAPP_ERROR");
  });
});

describe("connecting and disconnecting a local", () => {
  it("subscribes the app, stores the token encrypted and shows the number", async () => {
    const fake = fakeClient();
    const owner = await ownerWithRestaurant({ bindings: bindings(fake.client) });

    const res = await connect(owner);
    expect(res.status).toBe(201);
    expect((await res.json()) as object).toMatchObject({
      connection: {
        status: "connected",
        displayPhone: "5491100000000",
        displayName: "Lo de Marta",
        businessVerified: true,
        coexistence: true,
        autoSend: true,
        statusDetail: null,
      },
    });
    expect(fake.calls.subscribe).toBe(1);

    const row = await env.DB.prepare(
      "SELECT access_token_enc, access_token_enc = 'meta-token' AS plain FROM whatsapp_connections WHERE restaurant_id = ?",
    )
      .bind(owner.restaurantId)
      .first<{ access_token_enc: string; plain: number }>();
    expect(row?.access_token_enc).toBeTruthy();
    expect(row?.plain).toBe(0);
    expect(await decryptToken(TOKEN_KEY, row!.access_token_enc)).toBe("meta-token");
  });

  it("reads the number from the WABA when coexistence only reports the WABA", async () => {
    const fake = fakeClient();
    const owner = await ownerWithRestaurant({ bindings: bindings(fake.client) });
    const res = await owner.client.post("/api/integrations/whatsapp/connect", {
      code: `code-${unique()}`,
      wabaId: `waba-${unique()}`,
    });
    expect(res.status).toBe(201);
    const row = await env.DB.prepare("SELECT phone_number_id FROM whatsapp_connections WHERE restaurant_id = ?")
      .bind(owner.restaurantId)
      .first<{ phone_number_id: string }>();
    expect(row?.phone_number_id).toBe("phone-from-waba");
  });

  describe("registering the number on the Cloud API", () => {
    const newNumber = async () => ({
      displayPhone: "5491100000000",
      displayName: "Lo de Marta",
      onBusinessApp: false,
      registered: false,
    });
    const coexistenceOf = (restaurantId: string) =>
      env.DB.prepare("SELECT coexistence, status FROM whatsapp_connections WHERE restaurant_id = ?")
        .bind(restaurantId)
        .first<{ coexistence: number; status: string }>();

    it("registers a new number and always sends it the same PIN", async () => {
      const fake = fakeClient();
      fake.client.phoneProfile = newNumber;
      const owner = await ownerWithRestaurant({ bindings: bindings(fake.client) });
      const phoneNumberId = `phone-${unique()}`;
      expect((await connect(owner, phoneNumberId)).status).toBe(201);
      expect((await connect(owner, phoneNumberId)).status).toBe(201);
      expect(fake.calls.registered).toHaveLength(2);
      expect(fake.calls.registered[0]!.phoneNumberId).toBe(phoneNumberId);
      expect(fake.calls.registered[0]!.pin).toMatch(/^\d{6}$/);
      expect(fake.calls.registered[1]).toEqual(fake.calls.registered[0]);
      expect(await coexistenceOf(owner.restaurantId)).toEqual({ coexistence: 0, status: "connected" });
    });

    it("does not register a number Meta already registered", async () => {
      const fake = fakeClient();
      fake.client.phoneProfile = async () => ({ ...(await newNumber()), registered: true });
      const owner = await ownerWithRestaurant({ bindings: bindings(fake.client) });
      expect((await connect(owner)).status).toBe(201);
      expect(fake.calls.registered).toEqual([]);
      expect(await coexistenceOf(owner.restaurantId)).toEqual({ coexistence: 0, status: "connected" });
    });

    it.each([
      ["the signup says it", { coexistence: true }, false],
      ["Meta says it", {}, true],
    ])("never registers a coexistence number when %s", async (_name, extra, onBusinessApp) => {
      const fake = fakeClient();
      fake.client.phoneProfile = async () => ({ ...(await newNumber()), onBusinessApp });
      const owner = await ownerWithRestaurant({ bindings: bindings(fake.client) });
      const res = await owner.client.post("/api/integrations/whatsapp/connect", {
        code: `code-${unique()}`,
        wabaId: `waba-${unique()}`,
        phoneNumberId: `phone-${unique()}`,
        ...extra,
      });
      expect(res.status).toBe(201);
      expect(fake.calls.registered).toEqual([]);
      expect(await coexistenceOf(owner.restaurantId)).toEqual({ coexistence: 1, status: "connected" });
    });

    it.each([
      [133005, "WhatsApp Manager"],
      [999, "No pudimos conectar WhatsApp"],
    ])("stores nothing and explains Meta's refusal %i", async (metaCode, text) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const fake = fakeClient();
      fake.client.phoneProfile = newNumber;
      fake.client.registerPhone = async () => {
        throw new WhatsappApiError(metaCode, "refused");
      };
      const owner = await ownerWithRestaurant({ bindings: bindings(fake.client) });
      const res = await connect(owner);
      expect(res.status).toBe(502);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe("WHATSAPP_ERROR");
      expect(body.error.message).toContain(text);
      expect(await coexistenceOf(owner.restaurantId)).toBeNull();
    });
  });

  it("turns the automatic switch off and on", async () => {
    const { client } = fakeClient();
    const owner = await ownerWithRestaurant({ bindings: bindings(client) });
    await connect(owner);

    const off = await owner.client.patch("/api/integrations/whatsapp", { autoSend: false });
    expect(off.status).toBe(200);
    expect((await off.json()) as { connection: { autoSend: boolean } }).toMatchObject({ connection: { autoSend: false } });

    const on = await owner.client.patch("/api/integrations/whatsapp", { autoSend: true });
    expect((await on.json()) as { connection: { autoSend: boolean } }).toMatchObject({ connection: { autoSend: true } });
  });

  it("unsubscribes the app, clears the token and keeps the notices", async () => {
    const fake = fakeClient();
    const owner = await ownerWithRestaurant({ bindings: bindings(fake.client) });
    await connect(owner);

    const res = await owner.client.delete("/api/integrations/whatsapp");
    expect(res.status).toBe(200);
    expect((await res.json()) as object).toMatchObject({ connection: { status: "disconnected" } });
    expect(fake.calls.unsubscribe).toBe(1);

    const row = await env.DB.prepare(
      "SELECT access_token_enc, status FROM whatsapp_connections WHERE restaurant_id = ?",
    )
      .bind(owner.restaurantId)
      .first();
    expect(row).toEqual({ access_token_enc: null, status: "disconnected" });
  });

  it("refuses to link a phone number already connected in another local", async () => {
    const { client } = fakeClient();
    const a = await ownerWithRestaurant({ bindings: bindings(client) });
    const b = await ownerWithRestaurant({ bindings: bindings(client) });
    const phoneNumberId = `phone-${unique()}`;

    expect((await connect(a, phoneNumberId)).status).toBe(201);
    const res = await connect(b, phoneNumberId);
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("WHATSAPP_PHONE_IN_USE");
  });

  it("turns a Meta failure into WHATSAPP_ERROR without storing a connection", async () => {
    const failing: WhatsappClient = {
      ...fakeClient().client,
      exchangeCode: async () => {
        throw new WhatsappApiError(190, "expired");
      },
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const owner = await ownerWithRestaurant({ bindings: bindings(failing) });
    const res = await connect(owner);
    expect(res.status).toBe(502);
    expect(await errorCode(res)).toBe("WHATSAPP_ERROR");
    expect(
      await env.DB.prepare("SELECT restaurant_id FROM whatsapp_connections WHERE restaurant_id = ?")
        .bind(owner.restaurantId)
        .first(),
    ).toBeNull();
  });
});

describe("permissions and tenant isolation", () => {
  it("lets integrations.view read and only integrations.edit connect or configure", async () => {
    const { client } = fakeClient();
    const owner = await ownerWithRestaurant({ bindings: bindings(client) });
    const staff = await staffClient({ owner, permissions: ["integrations.view"], bindings: bindings(client) });

    expect((await staff.client.get("/api/integrations/whatsapp")).status).toBe(200);
    expect((await staff.client.patch("/api/integrations/whatsapp", { autoSend: false })).status).toBe(403);
    const denied = await staff.client.post("/api/integrations/whatsapp/connect", {
      code: "code",
      wabaId: "waba",
      phoneNumberId: "phone",
    });
    expect(denied.status).toBe(403);
  });

  it("never shows the connection of another local", async () => {
    const { client } = fakeClient();
    const a = await ownerWithRestaurant({ bindings: bindings(client) });
    const b = await ownerWithRestaurant({ bindings: bindings(client) });
    await connect(a);

    const res = await b.client.get("/api/integrations/whatsapp");
    expect(res.status).toBe(200);
    expect((await res.json()) as object).toMatchObject({ connection: null });
  });
});
