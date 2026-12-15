import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Catalog, Member, MemberList, MyRestaurant, Restaurant, Role } from "@menucito/shared";
import { TEST_PASSWORD, errorCode, ownerWithRestaurant, signedInClient, unique, type OwnerFixture } from "./helpers";

const FLAG_ON = { ALLOW_PLAN_SWITCH: "true" };

async function setPlan(restaurantId: string, plan: "basic" | "pro") {
  await env.DB.prepare("UPDATE owner_accounts SET plan = ? WHERE id = (SELECT account_id FROM restaurants WHERE id = ?)")
    .bind(plan, restaurantId)
    .run();
}

async function setMaxLocalesOverride(restaurantId: string, override: number | null) {
  await env.DB.prepare(
    "UPDATE owner_accounts SET max_locales_override = ? WHERE id = (SELECT account_id FROM restaurants WHERE id = ?)",
  )
    .bind(override, restaurantId)
    .run();
}

async function addLocale(owner: OwnerFixture, name: string, slug = `local-${unique()}`): Promise<Restaurant> {
  const res = await owner.client.post("/api/restaurants", { name, slug, whatsapp: "11 1234-5678" });
  expect(res.status).toBe(201);
  return (await res.json()) as Restaurant;
}

describe("multi-local plan limits", () => {
  it("enforces Free (1), Pro (2) and manual max_locales_override", async () => {
    const owner = await ownerWithRestaurant({ bindings: FLAG_ON, plan: "free" });

    // Free plan caps at 1 locale.
    const freeBlocked = await owner.client.post("/api/restaurants", {
      name: "Zona 2",
      slug: `z2-${unique()}`,
      whatsapp: "11 1234-5678",
    });
    expect(freeBlocked.status).toBe(403);
    expect(await freeBlocked.json()).toMatchObject({ error: { code: "PLAN_LIMIT", limit: "locales" } });

    // Pro plan allows a 2nd locale, blocks the 3rd.
    expect((await owner.client.put("/api/restaurants/me/plan", { plan: "pro" })).status).toBe(200);
    const local2 = await addLocale(owner, "Zona 2");
    expect(local2.plan).toBe("pro");

    const me = (await (await owner.client.get("/api/restaurants/me")).json()) as MyRestaurant;
    expect(me.isOwner).toBe(true);
    expect(me.account).toEqual({
      plan: "pro",
      extraLocales: 0,
      maxLocales: 2,
      localesCount: 2,
      localesUsage: { used: 2, max: 2, canAdd: false },
    });
    expect(me.locales.map((l) => l.id)).toEqual([owner.restaurantId, local2.id]);

    const proBlocked = await owner.client.post("/api/restaurants", {
      name: "Zona 3",
      slug: `z3-${unique()}`,
      whatsapp: "11 1234-5678",
    });
    expect(proBlocked.status).toBe(403);
    expect(await proBlocked.json()).toMatchObject({ error: { code: "PLAN_LIMIT", limit: "locales" } });

    // Manual override unlocks additional locales.
    await setMaxLocalesOverride(owner.restaurantId, 5);
    const local3 = await addLocale(owner, "Zona 3");
    const meAfter = (await (await owner.client.get("/api/restaurants/me")).json()) as MyRestaurant;
    expect(meAfter.account).toEqual({
      plan: "pro",
      extraLocales: 0,
      maxLocales: 5,
      localesCount: 3,
      localesUsage: { used: 3, max: 5, canAdd: true },
    });
    expect(meAfter.locales.map((l) => l.id)).toContain(local3.id);

    // Plan switch updates every locale in the account.
    expect((await owner.client.put("/api/restaurants/me/plan", { plan: "basic" })).status).toBe(200);
    const local2Me = (await (
      await owner.client.request("/api/restaurants/me", { headers: { "X-Restaurant-Id": local2.id } })
    ).json()) as MyRestaurant;
    expect(local2Me.plan).toBe("basic");
    expect(local2Me.account.plan).toBe("basic");
  });
});

describe("multi-local HTTP isolation via X-Restaurant-Id", () => {
  it("isolates menu, cash and orders per locale and answers 404 on mismatched or foreign headers", async () => {
    const owner = await ownerWithRestaurant();
    const stranger = await ownerWithRestaurant();
    await setPlan(owner.restaurantId, "pro");
    const local2 = await addLocale(owner, "Sucursal 2");

    // Create a category and open cash in Local 1 (default without header).
    const cat1Res = await owner.client.post("/api/categories", { name: "Burgers L1" });
    expect(cat1Res.status).toBe(201);
    const cat1 = (await cat1Res.json()) as { id: string };
    expect(
      (await owner.client.post("/api/cash-sessions", { openingCashCents: 100_000, openingTransferCents: 0 })).status,
    ).toBe(201);

    // Switch header to Local 2: menu and cash are empty there.
    const cat2List = (await (
      await owner.client.request("/api/categories", { headers: { "X-Restaurant-Id": local2.id } })
    ).json()) as Catalog;
    expect(cat2List.categories).toHaveLength(0);

    const cash2 = await owner.client.request("/api/cash-sessions/current", { headers: { "X-Restaurant-Id": local2.id } });
    expect(cash2.status).toBe(200);
    expect(await cash2.json()).toMatchObject({ session: null });

    const cat2Res = await owner.client.request("/api/categories", {
      method: "POST",
      headers: { "X-Restaurant-Id": local2.id },
      body: JSON.stringify({ name: "Pizzas L2" }),
    });
    expect(cat2Res.status).toBe(201);
    const cat2 = (await cat2Res.json()) as { id: string };

    // Sending Local 2's category id while active header is Local 1 (or omitted) -> 404.
    const crossLocal = await owner.client.patch(`/api/categories/${cat2.id}`, { name: "Robada" });
    expect(crossLocal.status).toBe(404);
    expect(await errorCode(crossLocal)).toBe("CATEGORY_NOT_FOUND");

    // Sending Local 1's category id while header is Local 2 -> 404.
    const crossLocalRev = await owner.client.request(`/api/categories/${cat1.id}`, {
      method: "PATCH",
      headers: { "X-Restaurant-Id": local2.id },
      body: JSON.stringify({ name: "Robada" }),
    });
    expect(crossLocalRev.status).toBe(404);

    // Header pointing to another account's locale -> 404 RESTAURANT_NOT_FOUND, never 403.
    const foreignHeader = await owner.client.request("/api/restaurants/me", {
      headers: { "X-Restaurant-Id": stranger.restaurantId },
    });
    expect(foreignHeader.status).toBe(404);
    expect(await errorCode(foreignHeader)).toBe("RESTAURANT_NOT_FOUND");
  });
});

describe("account-level members, roles and locale access", () => {
  it("validates locales, honors allLocales for future locales, revokes access immediately and handles NO_LOCALES", async () => {
    const owner = await ownerWithRestaurant();
    const other = await ownerWithRestaurant();
    await setPlan(owner.restaurantId, "pro");
    const roleRes = await owner.client.post("/api/roles", { name: "Cajero", permissions: ["orders.view"] });
    expect(roleRes.status).toBe(201);
    const role = (await roleRes.json()) as Role;

    // Creating a member without locales -> 422 VALIDATION_ERROR.
    const noLocales = await owner.client.post("/api/members", {
      firstName: "Sin",
      lastName: "Local",
      email: `sin${unique()}@example.com`,
      password: TEST_PASSWORD,
      roleId: role.id,
      allLocales: false,
      restaurantIds: [],
    });
    expect(noLocales.status).toBe(422);
    expect(await noLocales.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR", message: expect.stringContaining("Elegí al menos un local") },
    });

    // Creating a member with a locale from another account -> 404 RESTAURANT_NOT_FOUND.
    const foreignLocale = await owner.client.post("/api/members", {
      firstName: "Ajeno",
      lastName: "Uno",
      email: `ajeno${unique()}@example.com`,
      password: TEST_PASSWORD,
      roleId: role.id,
      allLocales: false,
      restaurantIds: [other.restaurantId],
    });
    expect(foreignLocale.status).toBe(404);
    expect(await errorCode(foreignLocale)).toBe("RESTAURANT_NOT_FOUND");

    // Create an `allLocales` member BEFORE creating Local 2.
    const allEmail = `all${unique()}@example.com`;
    const allRes = await owner.client.post("/api/members", {
      firstName: "Sofía",
      lastName: "Todas",
      email: allEmail,
      password: TEST_PASSWORD,
      roleId: role.id,
      allLocales: true,
    });
    expect(allRes.status).toBe(201);

    // Create a single-locale member restricted to Local 1.
    const oneEmail = `one${unique()}@example.com`;
    const oneRes = await owner.client.post("/api/members", {
      firstName: "Diego",
      lastName: "Uno",
      email: oneEmail,
      password: TEST_PASSWORD,
      roleId: role.id,
      allLocales: false,
      restaurantIds: [owner.restaurantId],
    });
    expect(oneRes.status).toBe(201);
    const oneMember = (await oneRes.json()) as Member;

    // Now add Local 2: `allLocales` member sees it automatically; `oneMember` gets 404 on it.
    const local2 = await addLocale(owner, "Zona 2");
    const allClient = await signedInClient(allEmail);
    const allMe = (await (await allClient.get("/api/restaurants/me")).json()) as MyRestaurant;
    expect(allMe.locales.map((l) => l.id)).toEqual([owner.restaurantId, local2.id]);
    expect(
      (await allClient.request("/api/restaurants/me", { headers: { "X-Restaurant-Id": local2.id } })).status,
    ).toBe(200);

    const oneClient = await signedInClient(oneEmail);
    const forbiddenLocal2 = await oneClient.request("/api/restaurants/me", {
      headers: { "X-Restaurant-Id": local2.id },
    });
    expect(forbiddenLocal2.status).toBe(404);
    expect(await errorCode(forbiddenLocal2)).toBe("RESTAURANT_NOT_FOUND");

    // Filter GET /api/members by restaurantId.
    const onlyL2 = (await (await owner.client.get(`/api/members?restaurantId=${local2.id}`)).json()) as MemberList;
    expect(onlyL2.members.map((m) => m.email)).toEqual([owner.email, allEmail]);

    // Editing the shared role grants menu.view across ALL locales immediately.
    expect((await allClient.request("/api/categories", { headers: { "X-Restaurant-Id": local2.id } })).status).toBe(403);
    expect((await owner.client.patch(`/api/roles/${role.id}`, { permissions: ["orders.view", "menu.view"] })).status).toBe(200);
    expect((await allClient.request("/api/categories", { headers: { "X-Restaurant-Id": owner.restaurantId } })).status).toBe(200);
    expect((await allClient.request("/api/categories", { headers: { "X-Restaurant-Id": local2.id } })).status).toBe(200);

    // Move `oneMember` from Local 1 to Local 2 -> Local 1 immediately answers 404, Local 2 answers 200.
    expect(
      (await owner.client.patch(`/api/members/${oneMember.id}`, { allLocales: false, restaurantIds: [local2.id] })).status,
    ).toBe(200);
    const revokedL1 = await oneClient.request("/api/restaurants/me", {
      headers: { "X-Restaurant-Id": owner.restaurantId },
    });
    expect(revokedL1.status).toBe(404);
    expect(await errorCode(revokedL1)).toBe("RESTAURANT_NOT_FOUND");
    expect((await oneClient.get("/api/restaurants/me")).status).toBe(200);

    // Remove all locales from `oneMember` -> 403 NO_LOCALES.
    expect((await owner.client.patch(`/api/members/${oneMember.id}`, { allLocales: false, restaurantIds: [] })).status).toBe(200);
    const noneLeft = await oneClient.get("/api/restaurants/me");
    expect(noneLeft.status).toBe(403);
    expect(await errorCode(noneLeft)).toBe("NO_LOCALES");
  });

  it("scopes courier deliveries and deletion history across locales", async () => {
    const owner = await ownerWithRestaurant();
    await setPlan(owner.restaurantId, "pro");
    const local2 = await addLocale(owner, "Zona 2");

    const role = (await (await owner.client.post("/api/roles", { name: "Moto", permissions: [] })).json()) as Role;
    const courierEmail = `moto${unique()}@example.com`;
    const courier = (await (
      await owner.client.post("/api/members", {
        firstName: "Carlos",
        lastName: "Moto",
        email: courierEmail,
        password: TEST_PASSWORD,
        roleId: role.id,
        isCourier: true,
        allLocales: true,
      })
    ).json()) as Member;

    // Enable orders outside hours and add a product in Local 2, then place and assign a delivery order in Local 2.
    const l2Headers = { "X-Restaurant-Id": local2.id };
    await owner.client.request("/api/restaurants/me/settings", {
      method: "PATCH",
      headers: l2Headers,
      body: JSON.stringify({ acceptOrdersOutsideHours: true }),
    });
    const cat = (await (
      await owner.client.request("/api/categories", {
        method: "POST",
        headers: l2Headers,
        body: JSON.stringify({ name: "Comidas" }),
      })
    ).json()) as { id: string };
    const prod = (await (
      await owner.client.request("/api/products", {
        method: "POST",
        headers: l2Headers,
        body: JSON.stringify({ categoryId: cat.id, name: "Burger", priceCents: 100_000 }),
      })
    ).json()) as { id: string };
    const orderRes = await owner.client.request("/api/orders", {
      method: "POST",
      headers: l2Headers,
      body: JSON.stringify({
        source: "local",
        clientOrderId: crypto.randomUUID(),
        customer: { name: "Cliente", phone: "11 5555-6666", address: "Corrientes 1000" },
        fulfillment: "delivery",
        paymentMethod: "cash",
        expectedTotalCents: 100_000,
        items: [{ productId: prod.id, quantity: 1 }],
      }),
    });
    expect(orderRes.status).toBe(201);
    const order = (await orderRes.json()) as { id: string };
    await owner.client.request(`/api/orders/${order.id}/status`, {
      method: "PATCH",
      headers: l2Headers,
      body: JSON.stringify({ status: "ready", expectedStatus: "new" }),
    });
    expect(
      (
        await owner.client.request(`/api/orders/${order.id}/assign`, {
          method: "POST",
          headers: l2Headers,
          body: JSON.stringify({ courierMemberId: courier.id }),
        })
      ).status,
    ).toBe(200);

    // Courier sees 0 deliveries in Local 1 and 1 delivery in Local 2.
    const courierClient = await signedInClient(courierEmail);
    expect(await (await courierClient.request("/api/deliveries", { headers: { "X-Restaurant-Id": owner.restaurantId } })).json()).toHaveLength(0);
    expect(await (await courierClient.request("/api/deliveries", { headers: l2Headers })).json()).toHaveLength(1);

    // Deleting the courier while owner is on Local 1 still detects history in Local 2 -> 409 MEMBER_HAS_HISTORY.
    const del = await owner.client.delete(`/api/members/${courier.id}`);
    expect(del.status).toBe(409);
    expect(await errorCode(del)).toBe("MEMBER_HAS_HISTORY");
  });
});
