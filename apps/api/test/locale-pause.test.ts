import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { MyRestaurant, PublicMenuPaused, Restaurant, TransferTargetsResponse } from "@menucito/shared";
import { Client, errorCode, ownerWithRestaurant, unique, type OwnerFixture } from "./helpers";

const FLAG_ON = { ALLOW_PLAN_SWITCH: "true" };
const ORDER_ID = "10000000-0000-4000-8000-000000000001";

async function addLocale(owner: OwnerFixture, name: string): Promise<Restaurant> {
  const res = await owner.client.post("/api/restaurants", { name, slug: `local-${unique()}`, whatsapp: "11 1234-5678" });
  expect(res.status).toBe(201);
  return (await res.json()) as Restaurant;
}

/** An owner on Pro with two locales: `first` (oldest) and `second`. */
async function proOwnerWithTwoLocales() {
  const owner = await ownerWithRestaurant({ bindings: FLAG_ON });
  expect((await owner.client.put("/api/restaurants/me/plan", { plan: "pro" })).status).toBe(200);
  const second = await addLocale(owner, "Zona Dos");
  return { owner, first: { id: owner.restaurantId, slug: owner.slug }, second };
}

const me = async (owner: OwnerFixture, restaurantId: string) => {
  owner.client.setRestaurant(restaurantId);
  const body = (await (await owner.client.get("/api/restaurants/me")).json()) as MyRestaurant;
  owner.client.setRestaurant(null);
  return body;
};

const as = async <T>(owner: OwnerFixture, restaurantId: string, run: () => Promise<T>): Promise<T> => {
  owner.client.setRestaurant(restaurantId);
  try {
    return await run();
  } finally {
    owner.client.setRestaurant(null);
  }
};

describe("downgrade pauses locales instead of deleting them (spec 20c)", () => {
  it("asks which locales stay when the downgrade leaves too many, and changes nothing meanwhile", async () => {
    const { owner, first, second } = await proOwnerWithTwoLocales();

    const res = await owner.client.put("/api/restaurants/me/plan", { plan: "basic" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: "LOCALES_OVER_LIMIT", maxLocales: 1, locales: [{ id: first.id }, { id: second.id }] },
    });
    expect((await me(owner, first.id)).plan).toBe("pro");
  });

  it("rejects a keep list that is not exactly the cap or has foreign ids", async () => {
    const { owner, first, second } = await proOwnerWithTwoLocales();
    const stranger = await ownerWithRestaurant();

    for (const keepRestaurantIds of [[first.id, second.id], [], [stranger.restaurantId]]) {
      const res = await owner.client.put("/api/restaurants/me/plan", { plan: "basic", keepRestaurantIds });
      expect(res.status).toBe(422);
      expect(await errorCode(res)).toBe("VALIDATION_ERROR");
    }
    expect((await me(owner, first.id)).plan).toBe("pro");
  });

  it("pauses the others in the same change, reports it in /me and counts only active locales", async () => {
    const { owner, first, second } = await proOwnerWithTwoLocales();

    const res = await owner.client.put("/api/restaurants/me/plan", { plan: "basic", keepRestaurantIds: [second.id] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: first.id, plan: "basic", paused: true });

    const onSecond = await me(owner, second.id);
    expect(onSecond.paused).toBe(false);
    expect(onSecond.locales.map((l) => [l.id, l.paused])).toEqual([
      [first.id, true],
      [second.id, false],
    ]);
    expect(onSecond.account.localesUsage).toEqual({ used: 1, max: 1, canAdd: false });

    // Nothing is deleted and a paused locale cannot be bypassed by adding another one.
    const blocked = await owner.client.post("/api/restaurants", { name: "Otro", slug: `otro-${unique()}`, whatsapp: "11 1234-5678" });
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ error: { code: "PLAN_LIMIT", limit: "locales" } });
  });

  it("pauses nothing when the new plan has room", async () => {
    const owner = await ownerWithRestaurant({ bindings: FLAG_ON });
    expect((await owner.client.put("/api/restaurants/me/plan", { plan: "pro" })).status).toBe(200);
    expect((await owner.client.put("/api/restaurants/me/plan", { plan: "basic" })).status).toBe(200);
    expect((await me(owner, owner.restaurantId)).paused).toBe(false);
  });

  it("is read-only while paused: writes 403 LOCAL_PAUSED, reads 200, account and plan routes keep working", async () => {
    const { owner, first, second } = await proOwnerWithTwoLocales();
    await owner.client.put("/api/restaurants/me/plan", { plan: "basic", keepRestaurantIds: [second.id] });

    await as(owner, first.id, async () => {
      const write = await owner.client.post("/api/categories", { name: "Burgers" });
      expect(write.status).toBe(403);
      expect(await write.json()).toMatchObject({ error: { code: "LOCAL_PAUSED" } });
      expect((await owner.client.patch("/api/restaurants/me/settings", { acceptingOrders: false })).status).toBe(403);

      expect((await owner.client.get("/api/categories")).status).toBe(200);
      expect((await owner.client.get("/api/restaurants/me/settings")).status).toBe(200);
      expect((await owner.client.get("/api/members")).status).toBe(200);
      expect((await owner.client.put("/api/restaurants/me/plan", { plan: "pro" })).status).toBe(200);
    });
    // The upgrade above resumed it: writes work again.
    expect((await as(owner, first.id, () => owner.client.post("/api/categories", { name: "Burgers" }))).status).toBe(201);
  });

  it("still lets a paused locale close its open cash", async () => {
    const { owner, first, second } = await proOwnerWithTwoLocales();
    const open = await owner.client.post("/api/cash-sessions", { openingCashCents: 100_000, openingTransferCents: 0 });
    expect(open.status).toBe(201);
    await owner.client.put("/api/restaurants/me/plan", { plan: "basic", keepRestaurantIds: [second.id] });

    const close = await as(owner, first.id, () =>
      owner.client.post("/api/cash-sessions/current/close", { countedCashCents: 100_000, countedTransferCents: 0 }),
    );
    expect(close.status).toBe(200);
    const reopen = await as(owner, first.id, () =>
      owner.client.post("/api/cash-sessions", { openingCashCents: 0, openingTransferCents: 0 }),
    );
    expect(reopen.status).toBe(403);
  });

  it("answers diners with a paused page and 409 LOCAL_PAUSED on orders", async () => {
    const { owner, first, second } = await proOwnerWithTwoLocales();
    await owner.client.put("/api/restaurants/me/plan", { plan: "basic", keepRestaurantIds: [second.id] });

    const menu = await new Client().get(`/api/public/menus/${first.slug}`);
    expect(menu.status).toBe(200);
    expect(menu.headers.get("Cache-Control")).toBe("no-store");
    expect(await menu.json()).toEqual({ paused: true, name: "Lo de Marta", logoUrl: null } satisfies PublicMenuPaused);

    const order = await new Client().post(`/api/public/menus/${first.slug}/orders`, {
      items: [{ productId: "p1", quantity: 1 }],
      customer: { name: "Juan Perez", phone: "11 5555 1234", address: "Av. Corrientes 1234" },
      fulfillment: "delivery",
      paymentMethod: "cash",
      clientOrderId: ORDER_ID,
      expectedTotalCents: 100,
    });
    expect(order.status).toBe(409);
    expect(await errorCode(order)).toBe("LOCAL_PAUSED");

    const active = await new Client().get(`/api/public/menus/${second.slug}`);
    expect(await active.json()).toHaveProperty("restaurant");
  });

  it("resumes paused locales, oldest first, up to the new cap when the plan goes back up", async () => {
    const { owner, first, second } = await proOwnerWithTwoLocales();
    await owner.client.put("/api/restaurants/me/plan", { plan: "basic", keepRestaurantIds: [second.id] });
    expect((await me(owner, second.id)).locales.some((l) => l.paused)).toBe(true);

    expect((await owner.client.put("/api/restaurants/me/plan", { plan: "pro" })).status).toBe(200);
    const after = await me(owner, second.id);
    expect(after.locales.map((l) => l.paused)).toEqual([false, false]);
    expect(after.account.localesUsage).toEqual({ used: 2, max: 2, canAdd: false });
    expect(await (await new Client().get(`/api/public/menus/${first.slug}`)).json()).toHaveProperty("restaurant");
  });

  it("keeps canAdd true up to a manual override on Pro", async () => {
    const { owner, first } = await proOwnerWithTwoLocales();
    await env.DB.prepare("UPDATE owner_accounts SET max_locales_override = 5 WHERE id = (SELECT account_id FROM restaurants WHERE id = ?)")
      .bind(first.id)
      .run();
    expect((await me(owner, first.id)).account.localesUsage).toEqual({ used: 2, max: 5, canAdd: true });
  });

  it("marks a paused locale as a transfer target and refuses to export into it", async () => {
    const { owner, first, second } = await proOwnerWithTwoLocales();
    const cat = (await (await as(owner, second.id, () => owner.client.post("/api/categories", { name: "Burgers" }))).json()) as {
      id: string;
    };
    await owner.client.put("/api/restaurants/me/plan", { plan: "basic", keepRestaurantIds: [second.id] });

    const targets = await as(owner, second.id, async () => {
      return (await (await owner.client.get("/api/menu/transfer-targets")).json()) as TransferTargetsResponse;
    });
    expect(targets.targets.map((t) => [t.id, t.status])).toEqual([[first.id, "paused"]]);

    const exported = await as(owner, second.id, () =>
      owner.client.post("/api/menu/export", { toRestaurantIds: [first.id], categoryIds: [cat.id], onConflict: "skip" }),
    );
    expect(exported.status).toBe(409);
    expect(await errorCode(exported)).toBe("LOCAL_PAUSED");
  });
});
