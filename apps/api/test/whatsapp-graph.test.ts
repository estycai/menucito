import { afterEach, describe, expect, it, vi } from "vitest";
import { createWhatsappClient } from "../src/whatsapp/graph";

function stubFetch() {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return Response.json({ success: true });
  });
  return calls;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("WhatsApp client subscribeApp", () => {
  it("sends this environment's webhook URL as the WABA override", async () => {
    const calls = stubFetch();
    const client = createWhatsappClient({
      META_APP_ID: "app",
      META_APP_SECRET: "secret",
      WHATSAPP_WEBHOOK_URL: "https://app-staging.example.com/api/webhooks/whatsapp",
      WHATSAPP_WEBHOOK_VERIFY_TOKEN: "verify-token",
    });

    await client.subscribeApp("waba-1", "local-token");

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toMatch(/\/waba-1\/subscribed_apps$/);
    expect(calls[0]!.init.method).toBe("POST");
    expect(new Headers(calls[0]!.init.headers).get("Authorization")).toBe("Bearer local-token");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      override_callback_uri: "https://app-staging.example.com/api/webhooks/whatsapp",
      verify_token: "verify-token",
    });
  });

  it("sends no override without a webhook URL (the app-level URL applies)", async () => {
    const calls = stubFetch();
    const client = createWhatsappClient({
      META_APP_ID: "app",
      META_APP_SECRET: "secret",
      WHATSAPP_WEBHOOK_VERIFY_TOKEN: "verify-token",
    });

    await client.subscribeApp("waba-1", "local-token");

    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.body).toBeUndefined();
  });
});

describe("WhatsApp client phone registration", () => {
  const client = () => createWhatsappClient({ META_APP_ID: "app", META_APP_SECRET: "secret" });

  it("posts the PIN to the number", async () => {
    const calls = stubFetch();
    await client().registerPhone("phone-1", "local-token", "012345");
    expect(calls[0]!.url).toMatch(/\/phone-1\/register$/);
    expect(calls[0]!.init.method).toBe("POST");
    expect(new Headers(calls[0]!.init.headers).get("Authorization")).toBe("Bearer local-token");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ messaging_product: "whatsapp", pin: "012345" });
  });

  it.each([
    [{ status: "PENDING", is_on_biz_app: false }, { registered: false, onBusinessApp: false }],
    [{ status: "CONNECTED", is_on_biz_app: true }, { registered: true, onBusinessApp: true }],
    [{}, { registered: false, onBusinessApp: false }],
  ])("reads the registration state from %o", async (fields, expected) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ display_phone_number: "+54 9 11 0000-0000", verified_name: "Marta", ...fields }),
    );
    expect(await client().phoneProfile("phone-1", "local-token")).toEqual({
      displayPhone: "5491100000000",
      displayName: "Marta",
      ...expected,
    });
  });
});
