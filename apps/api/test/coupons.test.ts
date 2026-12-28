import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import type {
  CouponDetail,
  CouponListResponse,
  CouponMessageResponse,
  CouponOptionsResponse,
  CouponValidationResponse,
  CreateOrderResponse,
  OfferCouponResponse,
  OrderDetail,
  OrderEditPreview,
  PublicMenu,
} from "@menucito/shared";
import { Client, errorCode, ownerWithRestaurant, staffClient, unique } from "./helpers";

async function addProduct(client: Client, name: string, priceCents: number, categoryName = "Principales") {
  const catsRes = await client.get("/api/categories");
  const cats = (await catsRes.json()) as { categories: { id: string; name: string }[] };
  let cat = cats.categories.find((c) => c.name === categoryName);
  if (!cat) {
    const created = await client.post("/api/categories", { name: categoryName });
    cat = (await created.json()) as { id: string; name: string };
  }
  const prodRes = await client.post("/api/products", {
    categoryId: cat.id,
    name,
    description: "",
    priceCents,
    available: true,
  });
  const prod = (await prodRes.json()) as { id: string; name: string; priceCents: number };
  return { categoryId: cat.id, productId: prod.id, priceCents: prod.priceCents };
}

async function addSecondLocale(owner: Client, name = "Sucursal Norte") {
  const slug = `norte-${unique()}`;
  const res = await owner.post("/api/restaurants", {
    name,
    slug,
    whatsapp: "1155559999",
    delivery: true,
    takeaway: true,
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { id: string; slug: string };
  return { id: body.id, slug: body.slug };
}

function publicOrderBody(
  productId: string,
  expectedTotalCents: number,
  extra: Record<string, unknown> = {},
) {
  return {
    items: [{ productId, quantity: 1 }],
    customer: { name: "Ana Pérez", phone: "11 4444-1111" },
    fulfillment: "takeaway",
    paymentMethod: "cash",
    clientOrderId: crypto.randomUUID(),
    expectedTotalCents,
    ...extra,
  };
}

describe("28a · Coupons API & multi-locale permissions", () => {
  it("gates coupons to Pro plan (403 PLAN_FEATURE on basic/free)", async () => {
    const basic = await ownerWithRestaurant({ plan: "basic" });
    const res = await basic.client.get("/api/coupons");
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe("PLAN_FEATURE");
  });

  it("creates, rejects duplicate code ignoring case, locks fields after first order, and blocks delete when used", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const burger = await addProduct(owner.client, "Burger Clásica", 1_000_000);

    const createRes = await owner.client.post("/api/coupons", {
      code: "promo-20",
      kind: "percent",
      value: 20,
      capCents: 500_000,
      scope: "all",
      audience: "everyone",
      allLocales: true,
      maxUses: 5,
      maxUsesPerCustomer: 2,
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as CouponDetail;
    expect(created.code).toBe("PROMO-20");
    expect(created.status).toBe("active");
    expect(created.canDelete).toBe(true);
    expect(created.hasOrders).toBe(false);

    // Duplicate with different casing -> 409 COUPON_CODE_IN_USE
    const dup = await owner.client.post("/api/coupons", {
      code: "Promo-20",
      kind: "fixed",
      value: 100_000,
      allLocales: true,
    });
    expect(dup.status).toBe(409);
    expect(await errorCode(dup)).toBe("COUPON_CODE_IN_USE");

    // Unused coupon can be deleted; create a second one to test delete
    const tempRes = await owner.client.post("/api/coupons", {
      code: "BORRABLE",
      kind: "fixed",
      value: 100_000,
      allLocales: true,
    });
    const temp = (await tempRes.json()) as CouponDetail;
    expect((await owner.client.delete(`/api/coupons/${temp.id}`)).status).toBe(204);

    // Use PROMO-20 in an order (20% of $10.000 = $2.000 -> total $8.000)
    const pub = new Client();
    const orderRes = await pub.post(
      `/api/public/menus/${owner.slug}/orders`,
      publicOrderBody(burger.productId, 800_000, { couponCode: "promo-20" }),
    );
    expect(orderRes.status).toBe(201);
    const placed = (await orderRes.json()) as CreateOrderResponse;
    expect(placed.order.discountCents).toBe(200_000);
    expect(placed.order.couponCode).toBe("PROMO-20");
    expect(placed.order.totalCents).toBe(800_000);
    expect(decodeURIComponent(placed.whatsappUrl)).toContain("Descuento PROMO-20: −$2.000");

    // Locked fields cannot change after first order -> 409 COUPON_LOCKED
    const lockRes = await owner.client.patch(`/api/coupons/${created.id}`, { value: 30 });
    expect(lockRes.status).toBe(409);
    expect(await errorCode(lockRes)).toBe("COUPON_LOCKED");

    // Editable fields still work; maxUses below usedCount rejected
    const belowUsed = await owner.client.patch(`/api/coupons/${created.id}`, { maxUses: 0 });
    expect(belowUsed.status).toBe(422);

    const okPatch = await owner.client.patch(`/api/coupons/${created.id}`, { maxUses: 10, active: false });
    expect(okPatch.status).toBe(200);
    const patched = (await okPatch.json()) as CouponDetail;
    expect(patched.status).toBe("inactive");
    expect(patched.hasOrders).toBe(true);
    expect(patched.canDelete).toBe(false);

    // Delete fails once it has an order -> 409 COUPON_IN_USE
    const delRes = await owner.client.delete(`/api/coupons/${created.id}`);
    expect(delRes.status).toBe(409);
    expect(await errorCode(delRes)).toBe("COUPON_IN_USE");
  });

  it("enforces multi-locale visibility (404), allLocales (403), and partial-access read-only", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const locale2 = await addSecondLocale(owner.client);

    // Coupon on locale 2 only
    const c2Res = await owner.client.post("/api/coupons", {
      code: "SOLO-NORTE",
      kind: "fixed",
      value: 100_000,
      allLocales: false,
      restaurantIds: [locale2.id],
    });
    const c2 = (await c2Res.json()) as CouponDetail;

    // Coupon on both locales
    const cBothRes = await owner.client.post("/api/coupons", {
      code: "AMBOS",
      kind: "fixed",
      value: 100_000,
      allLocales: false,
      restaurantIds: [owner.restaurantId, locale2.id],
    });
    const cBoth = (await cBothRes.json()) as CouponDetail;

    // Member with access ONLY to locale 1
    const { client: member } = await staffClient({
      owner,
      permissions: ["coupons.view", "coupons.edit"],
    });

    // Cannot see locale2-only coupon -> 404
    expect((await member.get(`/api/coupons/${c2.id}`)).status).toBe(404);

    // Can see AMBOS in read-only mode (canEdit: false), cannot patch or delete -> 403
    const detailBoth = (await (await member.get(`/api/coupons/${cBoth.id}`)).json()) as CouponDetail;
    expect(detailBoth.canEdit).toBe(false);
    expect((await member.patch(`/api/coupons/${cBoth.id}`, { active: false })).status).toBe(403);
    expect((await member.delete(`/api/coupons/${cBoth.id}`)).status).toBe(403);

    // Cannot create with allLocales: true -> 403
    const allLocRes = await member.post("/api/coupons", {
      code: "TODOS-NO",
      kind: "fixed",
      value: 100_000,
      allLocales: true,
    });
    expect(allLocRes.status).toBe(403);

    const opts = (await (await member.get("/api/coupons/options")).json()) as CouponOptionsResponse;
    expect(opts.canSelectAllLocales).toBe(false);
    expect(opts.canViewCustomers).toBe(false);
    expect(opts.locales.map((l) => l.id)).toEqual([owner.restaurantId]);

    // List only shows coupons covering accessible locales
    const list = (await (await member.get("/api/coupons")).json()) as CouponListResponse;
    expect(list.items.map((i) => i.code)).toEqual(["AMBOS"]);
  });
});

describe("28a · Orders, validation reasons, concurrency, edit & customers", () => {
  it("covers every rejection reason, hasCoupons, idempotency, cancel-returns-use, and cross-locale limits", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const locale2 = await addSecondLocale(owner.client);
    const burger1 = await addProduct(owner.client, "Burger 1", 1_000_000);
    const drink1 = await addProduct(owner.client, "Gaseosa", 300_000, "Bebidas");
    owner.client.setRestaurant(locale2.id);
    const burger2 = await addProduct(owner.client, "Burger 2", 1_000_000);
    owner.client.setRestaurant(owner.restaurantId);

    const pub = new Client();

    // No coupons yet -> hasCoupons is false
    const menuBefore = (await (await pub.get(`/api/public/menus/${owner.slug}`)).json()) as PublicMenu;
    expect(menuBefore.hasCoupons).toBe(false);

    // 1. not_found
    const nf = await pub.post(`/api/public/menus/${owner.slug}/coupon`, {
      code: "NO-EXISTE",
      items: [{ productId: burger1.productId, quantity: 1 }],
    });
    expect(nf.status).toBe(409);
    expect(((await nf.json()) as { error: { reason: string } }).error.reason).toBe("not_found");

    // 2. expired
    await owner.client.post("/api/coupons", {
      code: "VENCIDO",
      kind: "percent",
      value: 10,
      endsAt: "2020-01-01",
      allLocales: true,
    });
    const exp = await pub.post(`/api/public/menus/${owner.slug}/coupon`, {
      code: "VENCIDO",
      items: [{ productId: burger1.productId, quantity: 1 }],
    });
    expect(exp.status).toBe(409);
    expect(((await exp.json()) as { error: { reason: string } }).error.reason).toBe("expired");

    // 3. below_minimum & no_items
    await owner.client.post("/api/coupons", {
      code: "SOLO-BURGER",
      kind: "fixed",
      value: 200_000,
      scope: "items",
      targets: [{ restaurantId: owner.restaurantId, productId: burger1.productId }],
      minOrderCents: 500_000,
      allLocales: true,
    });
    const menuAfter = (await (await pub.get(`/api/public/menus/${owner.slug}`)).json()) as PublicMenu;
    expect(menuAfter.hasCoupons).toBe(true);

    const below = await pub.post(`/api/public/menus/${owner.slug}/coupon`, {
      code: "SOLO-BURGER",
      items: [{ productId: drink1.productId, quantity: 1 }],
    });
    expect(below.status).toBe(409);
    expect(((await below.json()) as { error: { reason: string } }).error.reason).toBe("below_minimum");

    const noItems = await pub.post(`/api/public/menus/${owner.slug}/coupon`, {
      code: "SOLO-BURGER",
      items: [{ productId: drink1.productId, quantity: 2 }], // $6.000 >= $5.000 min, but no burger
    });
    expect(noItems.status).toBe(409);
    expect(((await noItems.json()) as { error: { reason: string } }).error.reason).toBe("no_items");

    // 4. not_linked & needsPhone when phone omitted
    await owner.client.post("/api/coupons", {
      code: "VIP-SOLO",
      kind: "fixed",
      value: 200_000,
      audience: "linked",
      customerPhones: ["11 4444-1111"],
      allLocales: true,
      maxUses: 2,
      maxUsesPerCustomer: 1,
    });

    const noPhone = await pub.post(`/api/public/menus/${owner.slug}/coupon`, {
      code: "VIP-SOLO",
      items: [{ productId: burger1.productId, quantity: 1 }],
    });
    expect(noPhone.status).toBe(200);
    expect(((await noPhone.json()) as CouponValidationResponse).needsPhone).toBe(true);

    const notLinked = await pub.post(`/api/public/menus/${owner.slug}/coupon`, {
      code: "VIP-SOLO",
      items: [{ productId: burger1.productId, quantity: 1 }],
      phone: "11 9999-8888",
    });
    expect(notLinked.status).toBe(409);
    expect(((await notLinked.json()) as { error: { reason: string } }).error.reason).toBe("not_linked");

    // 5. Cross-locale customer_limit, idempotency, and cancel returning use
    const clientOrderId = crypto.randomUUID();
    const okOrder = await pub.post(
      `/api/public/menus/${owner.slug}/orders`,
      publicOrderBody(burger1.productId, 800_000, { couponCode: "VIP-SOLO", clientOrderId }),
    );
    expect(okOrder.status).toBe(201);

    // Replay with same clientOrderId returns 200 without failing customer_limit
    const replay = await pub.post(
      `/api/public/menus/${owner.slug}/orders`,
      publicOrderBody(burger1.productId, 800_000, { couponCode: "VIP-SOLO", clientOrderId }),
    );
    expect(replay.status).toBe(200);

    // Same phone on locale 2 hits customer_limit (counted account-wide!)
    const crossLocale = await pub.post(
      `/api/public/menus/${locale2.slug}/orders`,
      publicOrderBody(burger2.productId, 800_000, { couponCode: "VIP-SOLO" }),
    );
    expect(crossLocale.status).toBe(409);
    expect(((await crossLocale.json()) as { error: { reason: string } }).error.reason).toBe("customer_limit");

    // Cancel first order -> returns the use so locale 2 succeeds!
    const listRes = await owner.client.get("/api/orders");
    const ordersList = (await listRes.json()) as { orders: { id: string }[] };
    const cancelRes = await owner.client.patch(`/api/orders/${ordersList.orders[0]!.id}/status`, { status: "cancelled" });
    expect(cancelRes.status).toBe(200);

    const retryLocale2 = await pub.post(
      `/api/public/menus/${locale2.slug}/orders`,
      publicOrderBody(burger2.productId, 800_000, { couponCode: "VIP-SOLO" }),
    );
    expect(retryLocale2.status).toBe(201);
  });

  it("replays the same order when a double submit takes the last coupon use", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const burger = await addProduct(owner.client, "Burger", 1_000_000);
    await owner.client.post("/api/coupons", { code: "DOBLE", kind: "fixed", value: 200_000, maxUses: 1 });

    const body = publicOrderBody(burger.productId, 800_000, { couponCode: "DOBLE" });
    const pub = new Client();
    const results = await Promise.all(
      [1, 2, 3].map(() => pub.post(`/api/public/menus/${owner.slug}/orders`, body)),
    );
    for (const res of results) expect([200, 201]).toContain(res.status);
    const numbers = await Promise.all(results.map(async (res) => ((await res.json()) as CreateOrderResponse).order.number));
    expect(new Set(numbers).size).toBe(1);
  });

  it("accepts more targets and linked customers than D1 binds per statement", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const { categoryId } = await addProduct(owner.client, "Base", 100_000);
    const ids = Array.from({ length: 120 }, (_, i) => `bulk-${unique()}-${i}`);
    await env.DB.batch(
      ids.map((id, i) =>
        env.DB.prepare(
          `INSERT INTO products (id, restaurant_id, category_id, name, price_cents, position, created_at, updated_at)
           SELECT ?1, restaurant_id, id, ?2, 100000, ?3, 0, 0 FROM categories WHERE id = ?4`,
        ).bind(id, `Producto ${i}`, i + 1, categoryId),
      ),
    );
    const options = (await (await owner.client.get("/api/coupons/options")).json()) as CouponOptionsResponse;
    const restaurantId = options.locales[0]!.id;
    const phones = Array.from({ length: 120 }, (_, i) => `11 5000-${String(1000 + i)}`);

    const created = await owner.client.post("/api/coupons", {
      code: "MUCHOS",
      kind: "percent",
      value: 10,
      scope: "items",
      audience: "linked",
      targets: ids.map((productId) => ({ restaurantId, productId })),
      customerPhones: phones,
    });
    expect(created.status).toBe(201);
    const detail = (await created.json()) as CouponDetail;
    expect(detail.targets).toHaveLength(120);
    expect(detail.linkedCustomersCount).toBe(120);

    const cleared = await owner.client.patch(`/api/coupons/${detail.id}`, { customerPhones: [] });
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as CouponDetail).linkedCustomersCount).toBe(0);
  });

  it("handles concurrent orders competing for the last coupon use (atomic D1 batch guard)", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const burger = await addProduct(owner.client, "Burger", 1_000_000);

    await owner.client.post("/api/coupons", {
      code: "ULTIMO-1",
      kind: "fixed",
      value: 200_000,
      allLocales: true,
      maxUses: 1,
      maxUsesPerCustomer: 1,
    });

    const pub = new Client();
    const [r1, r2] = await Promise.all([
      pub.post(
        `/api/public/menus/${owner.slug}/orders`,
        publicOrderBody(burger.productId, 800_000, {
          couponCode: "ULTIMO-1",
          customer: { name: "Uno", phone: "11 2222-1111" },
        }),
      ),
      pub.post(
        `/api/public/menus/${owner.slug}/orders`,
        publicOrderBody(burger.productId, 800_000, {
          couponCode: "ULTIMO-1",
          customer: { name: "Dos", phone: "11 2222-2222" },
        }),
      ),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
    const failed = r1.status === 409 ? r1 : r2;
    const err = (await failed.json()) as { error: { code: string; reason: string; newTotalCents: number } };
    expect(err.error.code).toBe("COUPON_REJECTED");
    expect(err.error.reason).toBe("exhausted");
    expect(err.error.newTotalCents).toBe(1_000_000);
  });

  it("recalculates coupon on edit order, preserves expired coupon, and requires removeCoupon when no longer applicable", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const burger = await addProduct(owner.client, "Burger", 1_000_000);
    const fries = await addProduct(owner.client, "Papas", 400_000);

    const cRes = await owner.client.post("/api/coupons", {
      code: "EDIT-20",
      kind: "percent",
      value: 20,
      minOrderCents: 900_000,
      allLocales: true,
    });
    const coupon = (await cRes.json()) as CouponDetail;

    // Create manual order with coupon (20% off $10.000 = $2.000 -> total $8.000)
    const manualRes = await owner.client.post("/api/orders", {
      items: [{ productId: burger.productId, quantity: 1 }],
      customer: { name: "Carlos", phone: "11 5555-2222" },
      fulfillment: "takeaway",
      paymentMethod: "cash",
      source: "local",
      clientOrderId: crypto.randomUUID(),
      expectedTotalCents: 800_000,
      couponCode: "EDIT-20",
    });
    expect(manualRes.status).toBe(201);
    const order = (await manualRes.json()) as OrderDetail;
    expect(order.discountCents).toBe(200_000);
    expect(order.couponCode).toBe("EDIT-20");

    // Expire the coupon now: editing the order should STILL keep the coupon!
    await env.DB.prepare("UPDATE promo_codes SET ends_at = '2020-01-01' WHERE id = ?").bind(coupon.id).run();

    // Add fries -> subtotal $14.000, 20% = $2.800, total $11.200
    const prev1Res = await owner.client.post(`/api/orders/${order.id}/items/preview`, {
      items: [
        { itemId: order.items[0]!.id, quantity: 1 },
        { productId: fries.productId, quantity: 1 },
      ],
      expectedUpdatedAt: order.updatedAt,
    });
    expect(prev1Res.status).toBe(200);
    const prev1 = (await prev1Res.json()) as OrderEditPreview;
    expect(prev1.discountCents).toBe(280_000);
    expect(prev1.totalCents).toBe(1_120_000);
    expect(prev1.couponRemoved).toBeNull();

    // Replace burger with only fries ($4.000 < $9.000 min) -> couponRemoved
    const prev2Res = await owner.client.post(`/api/orders/${order.id}/items/preview`, {
      items: [{ productId: fries.productId, quantity: 1 }],
      expectedUpdatedAt: order.updatedAt,
    });
    const prev2 = (await prev2Res.json()) as OrderEditPreview;
    expect(prev2.couponRemoved?.reason).toBe("below_minimum");
    expect(prev2.discountCents).toBe(0);
    expect(prev2.totalCents).toBe(400_000);

    // Save without removeCoupon -> 409 COUPON_NO_LONGER_APPLIES
    const failSave = await owner.client.put(`/api/orders/${order.id}/items`, {
      items: [{ productId: fries.productId, quantity: 1 }],
      expectedUpdatedAt: order.updatedAt,
      expectedTotalCents: 400_000,
    });
    expect(failSave.status).toBe(409);
    expect(await errorCode(failSave)).toBe("COUPON_NO_LONGER_APPLIES");

    // Save with removeCoupon: true -> clears promo_code_id and discount
    const okSave = await owner.client.put(`/api/orders/${order.id}/items`, {
      items: [{ productId: fries.productId, quantity: 1 }],
      expectedUpdatedAt: order.updatedAt,
      expectedTotalCents: 400_000,
      removeCoupon: true,
    });
    expect(okSave.status).toBe(200);
    const saved = (await okSave.json()) as OrderDetail;
    expect(saved.discountCents).toBe(0);
    expect(saved.couponCode).toBeNull();
    expect(saved.totalCents).toBe(400_000);
  });

  it("cleans up or migrates customer coupon links on delete / phone change respecting other locales", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const locale2 = await addSecondLocale(owner.client);

    // Create customer in locale 1 via import
    await owner.client.post("/api/customers/import", {
      rows: [{ row: 1, name: "Lucía", phone: "11 6666-1111", address: "", notes: "", tags: [] }],
    });
    const list1 = (await (await owner.client.get("/api/customers")).json()) as { items: { id: string; phone: string }[] };
    const cust1 = list1.items[0]!;

    // Link Lucía to a coupon
    const cRes = await owner.client.post("/api/coupons", {
      code: "LUCIA-VIP",
      kind: "fixed",
      value: 100_000,
      audience: "linked",
      customerPhones: [cust1.phone],
      allLocales: true,
    });
    const coupon = (await cRes.json()) as CouponDetail;
    expect(coupon.linkedCustomersCount).toBe(1);

    // Change Lucía's phone -> link moves to new phone
    const patchRes = await owner.client.patch(`/api/customers/${cust1.id}`, { phone: "11 6666-2222" });
    expect(patchRes.status).toBe(200);
    const afterMove = (await (await owner.client.get(`/api/coupons/${coupon.id}`)).json()) as CouponDetail;
    expect(afterMove.linkedCustomers?.[0]?.phone).toBe("5491166662222");

    // Also add same phone in locale 2, then delete in locale 1 -> link MUST STAY
    owner.client.setRestaurant(locale2.id);
    await owner.client.post("/api/customers/import", {
      rows: [{ row: 1, name: "Lucía Norte", phone: "11 6666-2222", address: "", notes: "", tags: [] }],
    });
    const list2 = (await (await owner.client.get("/api/customers")).json()) as { items: { id: string }[] };
    owner.client.setRestaurant(owner.restaurantId);
    expect((await owner.client.delete(`/api/customers/${cust1.id}`)).status).toBe(204);

    const stillLinked = (await (await owner.client.get(`/api/coupons/${coupon.id}`)).json()) as CouponDetail;
    expect(stillLinked.linkedCustomersCount).toBe(1);

    // Delete from locale 2 -> now orphaned, link is removed!
    owner.client.setRestaurant(locale2.id);
    expect((await owner.client.delete(`/api/customers/${list2.items[0]!.id}`)).status).toBe(204);
    const afterDelete = (await (await owner.client.get(`/api/coupons/${coupon.id}`)).json()) as CouponDetail;
    expect(afterDelete.linkedCustomersCount).toBe(0);
  });
});

describe("28b · Offering coupons, special coupons, WhatsApp opened & message template", () => {
  async function importCustomer(client: Client, name: string, phone: string) {
    await client.post("/api/customers/import", {
      rows: [{ row: 1, name, phone, address: "", notes: "", tags: [] }],
    });
    const list = (await (await client.get(`/api/customers?q=${encodeURIComponent(name)}`)).json()) as {
      items: { id: string; name: string; phone: string }[];
    };
    return list.items[0]!;
  }

  it("links existing coupon, grants 1 extra use only when exhausted, allows 1 more order (not 2), and is idempotent", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const burger = await addProduct(owner.client, "Burger", 1_000_000);
    const ana = await importCustomer(owner.client, "Ana Pérez", "11 7777-1111");

    const cRes = await owner.client.post("/api/coupons", {
      code: "VOLVE-10",
      kind: "percent",
      value: 10,
      maxUsesPerCustomer: 1,
      allLocales: true,
    });
    const coupon = (await cRes.json()) as CouponDetail;

    // 1. Link before Ana uses it -> extraUsesAdded = 0
    const link1Res = await owner.client.post(`/api/coupons/${coupon.id}/links`, { customerIds: [ana.id] });
    expect(link1Res.status).toBe(200);
    const link1 = (await link1Res.json()) as OfferCouponResponse;
    expect(link1.recipients[0]?.extraUsesAdded).toBe(0);

    // Repeating link while she still has 1 use -> still 0 extra
    const linkRepeat = (await (
      await owner.client.post(`/api/coupons/${coupon.id}/links`, { customerIds: [ana.id] })
    ).json()) as OfferCouponResponse;
    expect(linkRepeat.recipients[0]?.extraUsesAdded).toBe(0);

    // Ana uses the coupon once
    const pub = new Client();
    const order1 = await pub.post(
      `/api/public/menus/${owner.slug}/orders`,
      publicOrderBody(burger.productId, 900_000, {
        customer: { name: "Ana Pérez", phone: "11 7777-1111" },
        couponCode: "VOLVE-10",
      }),
    );
    expect(order1.status).toBe(201);

    // Second order without re-offering fails with customer_limit
    const blocked = await pub.post(
      `/api/public/menus/${owner.slug}/orders`,
      publicOrderBody(burger.productId, 900_000, {
        customer: { name: "Ana Pérez", phone: "11 7777-1111" },
        couponCode: "VOLVE-10",
      }),
    );
    expect(blocked.status).toBe(409);

    // 2. Offer again -> grants 1 extra use; repeating immediately grants 0
    const link2 = (await (
      await owner.client.post(`/api/coupons/${coupon.id}/links`, { customerIds: [ana.id] })
    ).json()) as OfferCouponResponse;
    expect(link2.recipients[0]?.extraUsesAdded).toBe(1);

    const link2Repeat = (await (
      await owner.client.post(`/api/coupons/${coupon.id}/links`, { customerIds: [ana.id] })
    ).json()) as OfferCouponResponse;
    expect(link2Repeat.recipients[0]?.extraUsesAdded).toBe(0);

    // Editing an "everyone" coupon the way the admin form does keeps the extra use
    const edited = await owner.client.patch(`/api/coupons/${coupon.id}`, { audience: "everyone", maxUses: 50 });
    expect(edited.status).toBe(200);
    expect(((await edited.json()) as CouponDetail).linkedCustomers).toMatchObject([{ extraUses: 1 }]);

    // Extra use allows ONE more order, and NOT a third
    const order2 = await pub.post(
      `/api/public/menus/${owner.slug}/orders`,
      publicOrderBody(burger.productId, 900_000, {
        customer: { name: "Ana Pérez", phone: "11 7777-1111" },
        couponCode: "VOLVE-10",
      }),
    );
    expect(order2.status).toBe(201);

    const order3 = await pub.post(
      `/api/public/menus/${owner.slug}/orders`,
      publicOrderBody(burger.productId, 900_000, {
        customer: { name: "Ana Pérez", phone: "11 7777-1111" },
        couponCode: "VOLVE-10",
      }),
    );
    expect(order3.status).toBe(409);
  });

  it("rejects non-offerable coupons (expired, inactive, other locale) with 409 and foreign customers with 404 without writing", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const otherOwner = await ownerWithRestaurant({ plan: "pro" });
    const locale2 = await addSecondLocale(owner.client);
    const ana = await importCustomer(owner.client, "Ana", "11 7777-2222");
    const foreignCust = await importCustomer(otherOwner.client, "Ajeno", "11 7777-3333");

    const expired = (await (
      await owner.client.post("/api/coupons", {
        code: "VENCIDO",
        kind: "fixed",
        value: 100_000,
        endsAt: "2020-01-01",
        allLocales: true,
      })
    ).json()) as CouponDetail;
    const expRes = await owner.client.post(`/api/coupons/${expired.id}/links`, { customerIds: [ana.id] });
    expect(expRes.status).toBe(409);
    expect(await errorCode(expRes)).toBe("COUPON_NOT_OFFERABLE");

    const otherLocaleCoupon = (await (
      await owner.client.post("/api/coupons", {
        code: "SOLO-NORTE",
        kind: "fixed",
        value: 100_000,
        allLocales: false,
        restaurantIds: [locale2.id],
      })
    ).json()) as CouponDetail;
    const locRes = await owner.client.post(`/api/coupons/${otherLocaleCoupon.id}/links`, { customerIds: [ana.id] });
    expect(locRes.status).toBe(409);
    expect(await errorCode(locRes)).toBe("COUPON_NOT_OFFERABLE");

    // Foreign customer -> 404, zero links written
    const active = (await (
      await owner.client.post("/api/coupons", {
        code: "ACTIVO-1",
        kind: "fixed",
        value: 100_000,
        allLocales: true,
      })
    ).json()) as CouponDetail;
    const foreignRes = await owner.client.post(`/api/coupons/${active.id}/links`, {
      customerIds: [ana.id, foreignCust.id],
    });
    expect(foreignRes.status).toBe(404);
    const detailAfter = (await (await owner.client.get(`/api/coupons/${active.id}`)).json()) as CouponDetail;
    expect(detailAfter.linkedCustomersCount).toBe(0);
  });

  it("creates special 1-use coupons atomically (all or nothing) and handles opened + opt-out 409 + message template", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const martin = await importCustomer(owner.client, "Martín Gómez", "11 8888-1111");
    const optOut = await importCustomer(owner.client, "No Molestar", "11 8888-2222");
    await owner.client.patch(`/api/customers/${optOut.id}`, { whatsappOptOut: true });

    // All-or-nothing: invalid customer id -> 404, zero coupons created
    const failSpecial = await owner.client.post("/api/coupons/special", {
      customerIds: [martin.id, "non-existent-id"],
      kind: "percent",
      value: 15,
      endsAt: "2099-06-01",
    });
    expect(failSpecial.status).toBe(404);
    const listBefore = (await (await owner.client.get("/api/coupons")).json()) as CouponListResponse;
    expect(listBefore.total).toBe(0);

    // Valid special batch for 2 customers
    const okSpecial = await owner.client.post("/api/coupons/special", {
      customerIds: [martin.id, optOut.id],
      kind: "percent",
      value: 15,
      endsAt: "2099-06-01",
    });
    expect(okSpecial.status).toBe(201);
    const specialData = (await okSpecial.json()) as OfferCouponResponse;
    expect(specialData.recipients).toHaveLength(2);
    expect(specialData.recipients[0]!.code).toMatch(/^MARTIN-[A-Z0-9]{4}$/);
    expect(specialData.recipients[1]!.code).toMatch(/^NO-[A-Z0-9]{4}$/);

    // Mark opened on Martín -> 200
    const openOk = await owner.client.post(`/api/coupons/${specialData.recipients[0]!.couponId}/links/opened`, {
      customerId: martin.id,
    });
    expect(openOk.status).toBe(200);
    const openBody = (await openOk.json()) as { whatsappOpenedAt: number };
    expect(openBody.whatsappOpenedAt).toBeGreaterThan(0);

    // Mark opened on opted-out customer -> 409 CUSTOMER_OPTED_OUT
    const openBlocked = await owner.client.post(`/api/coupons/${specialData.recipients[1]!.couponId}/links/opened`, {
      customerId: optOut.id,
    });
    expect(openBlocked.status).toBe(409);
    expect(await errorCode(openBlocked)).toBe("CUSTOMER_OPTED_OUT");

    // Coupon message template GET / PUT
    const msgDefault = (await (await owner.client.get("/api/coupons/message")).json()) as CouponMessageResponse;
    expect(msgDefault.message).toBeNull();
    expect(msgDefault.defaultMessage).toContain("{codigo}");

    const badMsg = await owner.client.put("/api/coupons/message", { message: "Falta el link {codigo}" });
    expect(badMsg.status).toBe(422);

    // The factory text is not kept as a custom one
    const factory = await owner.client.put("/api/coupons/message", { message: msgDefault.defaultMessage });
    expect(((await factory.json()) as CouponMessageResponse).message).toBeNull();

    // Special coupons cannot be born expired
    const past = await owner.client.post("/api/coupons/special", {
      customerIds: [martin.id],
      kind: "percent",
      value: 15,
      endsAt: "2020-01-01",
    });
    expect(past.status).toBe(422);

    const savedMsg = await owner.client.put("/api/coupons/message", {
      message: "Hola {nombre}, usá {codigo} en {link}",
    });
    expect(savedMsg.status).toBe(200);
    expect(((await savedMsg.json()) as CouponMessageResponse).message).toBe("Hola {nombre}, usá {codigo} en {link}");
  });

  it("lists what can be offered first when sorting by offer, and survives simultaneous links", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const ana = await importCustomer(owner.client, "Ana", "11 8888-4444");
    const create = async (body: Record<string, unknown>) =>
      (await (await owner.client.post("/api/coupons", { kind: "percent", value: 10, ...body })).json()) as CouponDetail;
    const reusable = await create({ code: "REUSABLE" });
    await owner.client.post("/api/coupons/special", { customerIds: [ana.id], kind: "percent", value: 15 });
    await create({ code: "VENCIDO", endsAt: "2020-01-01" });

    const list = (await (await owner.client.get("/api/coupons?sort=offer")).json()) as CouponListResponse;
    expect(list.items.map((item) => item.code.split("-")[0])).toEqual(["REUSABLE", "ANA", "VENCIDO"]);

    const both = await Promise.all(
      [1, 2].map(() => owner.client.post(`/api/coupons/${reusable.id}/links`, { customerIds: [ana.id] })),
    );
    expect(both.map((res) => res.status)).toEqual([200, 200]);
  });

  it("enforces coupons.offer without coupons.edit and Pro plan gating", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    const ana = await importCustomer(owner.client, "Ana", "11 8888-3333");
    const coupon = (await (
      await owner.client.post("/api/coupons", {
        code: "STAFF-10",
        kind: "percent",
        value: 10,
        allLocales: true,
      })
    ).json()) as CouponDetail;

    // Staff with coupons.offer + customers.view (no coupons.edit): can link & open, cannot create special or edit message
    const offerer = await staffClient({
      owner,
      permissions: ["coupons.view", "coupons.offer", "customers.view"],
    });
    expect((await offerer.client.post(`/api/coupons/${coupon.id}/links`, { customerIds: [ana.id] })).status).toBe(200);
    expect(
      (await offerer.client.post(`/api/coupons/${coupon.id}/links/opened`, { customerId: ana.id })).status,
    ).toBe(200);
    expect(
      (
        await offerer.client.post("/api/coupons/special", {
          customerIds: [ana.id],
          kind: "percent",
          value: 10,
        })
      ).status,
    ).toBe(403);
    expect(
      (await offerer.client.put("/api/coupons/message", { message: "{codigo} {link}" })).status,
    ).toBe(403);

    // Staff with coupons.offer WITHOUT customers.view -> 403 FORBIDDEN
    const noCustomers = await staffClient({
      owner,
      permissions: ["coupons.view", "coupons.offer"],
    });
    const noCustRes = await noCustomers.client.post(`/api/coupons/${coupon.id}/links`, { customerIds: [ana.id] });
    expect(noCustRes.status).toBe(403);
    expect(await errorCode(noCustRes)).toBe("FORBIDDEN");

    // Basic plan -> 403 PLAN_FEATURE
    const basic = await ownerWithRestaurant({ plan: "basic" });
    const basicRes = await basic.client.get("/api/coupons/message");
    expect(basicRes.status).toBe(403);
    expect(await errorCode(basicRes)).toBe("PLAN_FEATURE");
  });
});
