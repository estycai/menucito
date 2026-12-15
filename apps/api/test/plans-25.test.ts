import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { PLAN_LIMITS, type Member, type MyRestaurant, type PublicMenu, type Role } from "@menucito/shared";
import { Client, TEST_PASSWORD, ownerWithRestaurant, setAccountPlan, unique, type OwnerFixture } from "./helpers";

const FLAG_ON = { ALLOW_PLAN_SWITCH: "true" };
const errorBody = async (res: Response) => ((await res.json()) as { error: { code: string; limit?: string } }).error;

async function me(owner: OwnerFixture): Promise<MyRestaurant> {
  return (await (await owner.client.get("/api/restaurants/me")).json()) as MyRestaurant;
}

/** Places one online order through the public endpoint and returns the response. */
async function placeOrder(slug: string, productId: string, phone = "11 5555 1234") {
  return new Client().post(`/api/public/menus/${slug}/orders`, {
    items: [{ productId, quantity: 1 }],
    customer: { name: "Juan", phone },
    fulfillment: "takeaway",
    paymentMethod: "cash",
    clientOrderId: crypto.randomUUID(),
    expectedTotalCents: 100_000,
  });
}

async function storeWithProduct(plan: "free" | "basic" | "pro") {
  const owner = await ownerWithRestaurant({ plan });
  const category = (await (await owner.client.post("/api/categories", { name: "Burgers" })).json()) as { id: string };
  const productRes = await owner.client.post("/api/products", { categoryId: category.id, name: "Hamburguesa", priceCents: 100_000, available: true });
  expect(productRes.status).toBe(201);
  const product = (await productRes.json()) as { id: string };
  return { owner, productId: product.id };
}

/** Copies the order `orderId` `times` times (new id, number and token), as if they were placed this month. */
async function cloneOrder(restaurantId: string, orderId: string, times: number) {
  const columns = (await env.DB.prepare("SELECT name FROM pragma_table_info('orders')").all<{ name: string }>()).results.map(
    (row) => row.name,
  );
  const replaced: Record<string, string> = { id: "?1", number: "?2", client_token: "?3" };
  const select = columns.map((column) => replaced[column] ?? `"${column}"`).join(", ");
  const sql = `INSERT INTO orders (${columns.map((column) => `"${column}"`).join(", ")}) SELECT ${select} FROM orders WHERE id = ?4`;
  const max = await env.DB.prepare("SELECT max(number) AS n FROM orders WHERE restaurant_id = ?").bind(restaurantId).first<{ n: number }>();
  await env.DB.batch(
    Array.from({ length: times }, (_, i) =>
      env.DB.prepare(sql).bind(crypto.randomUUID(), (max?.n ?? 0) + i + 1, crypto.randomUUID(), orderId),
    ),
  );
}

async function addRole(owner: OwnerFixture): Promise<Role> {
  const res = await owner.client.post("/api/roles", { name: `Rol ${unique()}`, permissions: ["orders.view"] });
  expect(res.status).toBe(201);
  return (await res.json()) as Role;
}

function addMember(owner: OwnerFixture, roleId: string) {
  return owner.client.post("/api/members", {
    firstName: "Ana",
    lastName: "Pérez",
    email: `staff${unique()}@example.com`,
    password: TEST_PASSWORD,
    roleId,
    isCourier: false,
    allLocales: false,
    restaurantIds: [owner.restaurantId],
  });
}

describe("monthly cap of online orders (Gratis)", () => {
  it("refuses order 51 of the month with 409 ORDER_LIMIT_REACHED and tells the menu, /me and the cart", async () => {
    const { owner, productId } = await storeWithProduct("free");
    const first = await placeOrder(owner.slug, productId);
    expect(first.status).toBe(201);
    const firstId = (await env.DB.prepare("SELECT id FROM orders WHERE restaurant_id = ?").bind(owner.restaurantId).first<{ id: string }>())!.id;
    await cloneOrder(owner.restaurantId, firstId, PLAN_LIMITS.free.maxMonthlyOrders! - 1);

    const blocked = await placeOrder(owner.slug, productId, "11 5555 9999");
    expect(blocked.status).toBe(409);
    expect((await errorBody(blocked)).code).toBe("ORDER_LIMIT_REACHED");

    const menu = (await (await new Client().get(`/api/public/menus/${owner.slug}`)).json()) as PublicMenu;
    expect(menu.ordersLimitReached).toBe(true);
    expect(menu.restaurant.whatsapp).toBe("5491112345678");
    expect(menu.poweredByBadge).toBe(true);

    const mine = await me(owner);
    expect(mine.ordersThisMonth).toBe(50);
    expect(mine.maxMonthlyOrders).toBe(50);
  });

  it("does not count cancelled, manual or last month's orders", async () => {
    const { owner, productId } = await storeWithProduct("free");
    expect((await placeOrder(owner.slug, productId)).status).toBe(201);
    const firstId = (await env.DB.prepare("SELECT id FROM orders WHERE restaurant_id = ?").bind(owner.restaurantId).first<{ id: string }>())!.id;
    await cloneOrder(owner.restaurantId, firstId, 49);
    const ids = (await env.DB.prepare("SELECT id FROM orders WHERE restaurant_id = ? ORDER BY number").bind(owner.restaurantId).all<{ id: string }>())
      .results.map((row) => row.id);
    const lastMonth = Date.now() - 40 * 24 * 60 * 60 * 1000;
    await env.DB.batch([
      env.DB.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").bind(ids[0]),
      env.DB.prepare("UPDATE orders SET source = 'local' WHERE id = ?").bind(ids[1]),
      env.DB.prepare("UPDATE orders SET created_at = ? WHERE id = ?").bind(lastMonth, ids[2]),
    ]);

    expect((await me(owner)).ordersThisMonth).toBe(47);
    expect((await placeOrder(owner.slug, productId, "11 5555 7777")).status).toBe(201);
  });

  it("has no cap on Común", async () => {
    const { owner } = await storeWithProduct("basic");
    const mine = await me(owner);
    expect(mine.maxMonthlyOrders).toBeNull();
    const menu = (await (await new Client().get(`/api/public/menus/${owner.slug}`)).json()) as PublicMenu;
    expect(menu).toMatchObject({ ordersLimitReached: false, poweredByBadge: false });
    expect(menu.restaurant.whatsapp).toBeNull();
  });
});

describe("plan features (403 PLAN_FEATURE)", () => {
  it("locks couriers, customers, WhatsApp, cash and zones on Gratis", async () => {
    const owner = await ownerWithRestaurant({ plan: "free" });
    for (const path of ["/api/couriers", "/api/customers", "/api/customer-tags", "/api/integrations/whatsapp"]) {
      const res = await owner.client.get(path);
      expect(res.status, path).toBe(403);
      expect((await errorBody(res)).code, path).toBe("PLAN_FEATURE");
    }
    const zones = await owner.client.request("/api/restaurants/me/location", {
      method: "PUT",
      body: JSON.stringify({ deliveryMode: "zones", address: "Av. Corrientes 1234", addressNotes: null, lat: -34.6, lng: -58.4, placeId: null }),
    });
    expect(zones.status).toBe(403);
    expect((await errorBody(zones)).code).toBe("PLAN_FEATURE");
  });

  it("refuses marking a member as courier on a plan without couriers", async () => {
    const owner = await ownerWithRestaurant({ plan: "free" });
    const res = await owner.client.request(`/api/members/${owner.memberId}`, { method: "PATCH", body: JSON.stringify({ isCourier: true }) });
    expect(res.status).toBe(403);
    expect((await errorBody(res)).code).toBe("PLAN_FEATURE");
  });

  it("opens them on Común", async () => {
    const owner = await ownerWithRestaurant({ plan: "basic" });
    for (const path of ["/api/couriers", "/api/customers", "/api/integrations/whatsapp"]) {
      expect((await owner.client.get(path)).status, path).not.toBe(403);
    }
  });
});

describe("member cap (403 PLAN_LIMIT members)", () => {
  it("allows only the owner on Gratis and three people on Común", async () => {
    const free = await ownerWithRestaurant({ plan: "free" });
    const freeRole = await addRole(free);
    const refused = await addMember(free, freeRole.id);
    expect(refused.status).toBe(403);
    expect(await errorBody(refused)).toMatchObject({ code: "PLAN_LIMIT", limit: "members" });

    const basic = await ownerWithRestaurant({ plan: "basic" });
    const role = await addRole(basic);
    expect((await addMember(basic, role.id)).status).toBe(201);
    expect((await addMember(basic, role.id)).status).toBe(201);
    expect((await addMember(basic, role.id)).status).toBe(403);
  });

  it("deactivates the newest members on a downgrade and brings them back on an upgrade", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro", bindings: FLAG_ON });
    const role = await addRole(owner);
    const created: Member[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await addMember(owner, role.id);
      expect(res.status).toBe(201);
      created.push((await res.json()) as Member);
    }

    expect((await owner.client.put("/api/restaurants/me/plan", { plan: "basic" })).status).toBe(200);
    const after = (await (await owner.client.get("/api/members?page=1&limit=50")).json()) as { members: Member[] };
    const active = (id: string) => after.members.find((member) => member.id === id)?.active;
    expect(active(owner.memberId)).toBe(true);
    expect([active(created[0]!.id), active(created[1]!.id), active(created[2]!.id)]).toEqual([true, true, false]);

    expect((await owner.client.put("/api/restaurants/me/plan", { plan: "pro" })).status).toBe(200);
    const back = (await (await owner.client.get("/api/members?page=1&limit=50")).json()) as { members: Member[] };
    expect(back.members.every((member) => member.active)).toBe(true);
  });
});

describe("extra locales (Pro)", () => {
  const addLocale = (owner: OwnerFixture, addExtraLocale?: boolean) =>
    owner.client.post("/api/restaurants", { name: "Otro", slug: `otro-${unique()}`, whatsapp: "11 1234-5678", addExtraLocale });

  it("adds one extra locale over the included ones when the owner confirms it", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro", bindings: FLAG_ON });
    expect((await addLocale(owner)).status).toBe(201);

    const refused = await addLocale(owner);
    expect(refused.status).toBe(403);
    expect(await errorBody(refused)).toMatchObject({ code: "PLAN_LIMIT", limit: "locales" });

    expect((await addLocale(owner, true)).status).toBe(201);
    const mine = await me(owner);
    expect(mine.account).toMatchObject({ plan: "pro", extraLocales: 1, maxLocales: 3, localesCount: 3 });
  });

  it("is refused without the plan switch and on Común", async () => {
    const pro = await ownerWithRestaurant({ plan: "pro" });
    expect((await addLocale(pro)).status).toBe(201);
    expect((await addLocale(pro, true)).status).toBe(403);

    const basic = await ownerWithRestaurant({ plan: "basic", bindings: FLAG_ON });
    await setAccountPlan(basic.restaurantId, "basic");
    expect((await addLocale(basic, true)).status).toBe(403);
  });
});
