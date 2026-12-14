import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AddonGroup, Category, Product, PublicMenu, Restaurant, SalesReport } from "@menucito/shared";
import { Client, captureEmails } from "./helpers";

let sink: ReturnType<typeof captureEmails>;
beforeEach(() => {
  sink = captureEmails();
});
afterEach(() => sink.restore());

let counter = 0;
const unique = () => `${Date.now()}${counter++}`;

async function owner(plan: "basic" | "pro" = "pro") {
  const email = `addons${unique()}@example.com`;
  await new Client().post("/api/auth/sign-up/email", { name: "Marta", email, password: "password-123", callbackURL: "/" });
  const client = new Client();
  await client.open(sink.last().link);
  const res = await client.post("/api/restaurants", {
    name: "Burger Co",
    slug: `addons-${unique()}`,
    whatsapp: "011 15 1234-5678",
    delivery: true,
    takeaway: true,
  });
  expect(res.status).toBe(201);
  const restaurant = (await res.json()) as Restaurant;
  if (plan === "pro") {
    await env.DB.prepare("UPDATE owner_accounts SET plan = 'pro' WHERE id = (SELECT account_id FROM restaurants WHERE id = ?)")
      .bind(restaurant.id)
      .run();
  }
  return { client, restaurant };
}

async function createCategory(client: Client, name: string) {
  const res = await client.post("/api/categories", { name });
  expect(res.status).toBe(201);
  return (await res.json()) as Category;
}

describe("23b: addon groups CRUD, order, public menu, orders and reports", () => {
  it("supports full CRUD, duplicate without assignments, visibility toggle, block reorder, duplicate title 409, Basic 403 and tenant 404", async () => {
    const { client } = await owner("pro");
    const cat = await createCategory(client, "Hamburguesas");
    const prod = (await (
      await client.post("/api/products", { categoryId: cat.id, name: "CHEESE CO", priceCents: 1_000_000 })
    ).json()) as Product;

    // Create optional group
    const optRes = await client.post("/api/addon-groups", {
      title: "AGREGÁ DIP",
      required: false,
      maxQty: 2,
      addons: [
        { name: "Cheddar", priceCents: 50_000, costCents: 15_000, maxQty: 2, visible: true, available: true },
        { name: "Alioli", priceCents: 40_000, maxQty: 1, visible: true, available: true },
      ],
      productIds: [prod.id],
    });
    expect(optRes.status).toBe(201);
    const optGroup = (await optRes.json()) as AddonGroup;
    expect(optGroup.productIds).toEqual([prod.id]);

    // Duplicate title (case-insensitive) -> 409
    const dupTitleRes = await client.post("/api/addon-groups", {
      title: "agregá dip",
      required: false,
      maxQty: 1,
      addons: [{ name: "BBQ", priceCents: 0, maxQty: 1 }],
    });
    expect(dupTitleRes.status).toBe(409);

    // Create required group (must appear before optional in GET)
    const reqRes = await client.post("/api/addon-groups", {
      title: "ELEGÍ TU BEBIDA",
      required: true,
      minQty: 1,
      maxQty: 1,
      addons: [
        { name: "Coca-Cola", priceCents: 200_000, maxQty: 1 },
        { name: "Agua", priceCents: 0, maxQty: 1 },
      ],
      productIds: [prod.id],
    });
    expect(reqRes.status).toBe(201);
    const reqGroup = (await reqRes.json()) as AddonGroup;

    const list1 = ((await (await client.get("/api/addon-groups")).json()) as { groups: AddonGroup[] }).groups;
    expect(list1.map((g) => g.id)).toEqual([reqGroup.id, optGroup.id]);

    // Duplicate creates "(copia)" with same addons and NO product assignments
    const dupRes = await client.post(`/api/addon-groups/${optGroup.id}/duplicate`, {});
    expect(dupRes.status).toBe(201);
    const dupGroup = (await dupRes.json()) as AddonGroup;
    expect(dupGroup.title).toBe("AGREGÁ DIP (copia)");
    expect(dupGroup.addons).toHaveLength(2);
    expect(dupGroup.productIds).toEqual([]);

    // Reorder optional block: swap dupGroup before optGroup
    const reorderRes = await client.request("/api/addon-groups/order", {
      method: "PUT",
      body: JSON.stringify({ required: [reqGroup.id], optional: [dupGroup.id, optGroup.id] }),
    });
    expect(reorderRes.status).toBe(204);
    const list2 = ((await (await client.get("/api/addon-groups")).json()) as { groups: AddonGroup[] }).groups;
    expect(list2.map((g) => g.id)).toEqual([reqGroup.id, dupGroup.id, optGroup.id]);

    // Toggle visible
    const visRes = await client.request(`/api/addon-groups/${dupGroup.id}/visible`, {
      method: "PATCH",
      body: JSON.stringify({ visible: false }),
    });
    expect(visRes.status).toBe(200);
    expect(((await visRes.json()) as AddonGroup).visible).toBe(false);

    // Cross-tenant -> 404
    const other = await owner("pro");
    expect((await other.client.delete(`/api/addon-groups/${optGroup.id}`)).status).toBe(404);

    // Basic plan -> 403 PLAN_FEATURE
    const basic = await owner("basic");
    const basicRes = await basic.client.post("/api/addon-groups", {
      title: "Dips",
      maxQty: 1,
      addons: [{ name: "Cheddar", priceCents: 50_000, maxQty: 1 }],
    });
    expect(basicRes.status).toBe(403);
    expect(((await basicRes.json()) as { error: { code: string } }).error.code).toBe("PLAN_FEATURE");

    // Delete group
    expect((await client.delete(`/api/addon-groups/${dupGroup.id}`)).status).toBe(204);
  });

  it("publishes addon groups cleanly without costs/hidden, hides on Basic, validates orders and feeds addonSales report", async () => {
    const { client, restaurant } = await owner("pro");
    const cat = await createCategory(client, "Hamburguesas");
    const prod = (await (
      await client.post("/api/products", {
        categoryId: cat.id,
        name: "CHEESE CO",
        variants: [{ name: "Doble", priceCents: 1_300_000, visible: true, available: true }],
      })
    ).json()) as Product;
    const otherProd = (await (
      await client.post("/api/products", { categoryId: cat.id, name: "Papas", priceCents: 400_000 })
    ).json()) as Product;
    const dobleId = prod.variants[0]!.id;

    const reqGroup = (await (
      await client.post("/api/addon-groups", {
        title: "ELEGÍ TU BEBIDA",
        required: true,
        minQty: 1,
        maxQty: 1,
        addons: [
          { name: "Coca", priceCents: 200_000, costCents: 80_000, maxQty: 1, visible: true, available: true },
          { name: "Agotada", priceCents: 200_000, maxQty: 1, visible: true, available: false },
          { name: "Oculta", priceCents: 200_000, maxQty: 1, visible: false, available: true },
        ],
        productIds: [prod.id],
      })
    ).json()) as AddonGroup;

    const optGroup = (await (
      await client.post("/api/addon-groups", {
        title: "AGREGÁ DIP",
        required: false,
        maxQty: 2,
        addons: [{ name: "Cheddar", priceCents: 50_000, maxQty: 2, visible: true, available: true }],
        productIds: [prod.id],
      })
    ).json()) as AddonGroup;

    const cocaId = reqGroup.addons[0]!.id;
    const agotadaId = reqGroup.addons[1]!.id;
    const cheddarId = optGroup.addons[0]!.id;

    // Public menu on Pro: no costCents, no hidden addon
    const pubMenu = (await (await new Client().get(`/api/public/menus/${restaurant.slug}`)).json()) as PublicMenu;
    expect(pubMenu.restaurant.addonGroups.map((g) => g.id)).toEqual([reqGroup.id, optGroup.id]);
    expect(pubMenu.restaurant.addonGroups[0]!.addons.map((a) => a.name)).toEqual(["Coca", "Agotada"]);
    expect(JSON.stringify(pubMenu)).not.toContain("costCents");
    expect(JSON.stringify(pubMenu)).not.toContain("Oculta");
    expect(pubMenu.categories[0]!.products.find((p) => p.id === prod.id)?.addonGroupIds).toEqual([reqGroup.id, optGroup.id]);

    const pub = new Client();
    const baseOrder = {
      customer: { name: "Juan", phone: "11 5555 1234", address: "Calle 1" },
      fulfillment: "delivery",
      paymentMethod: "cash",
    };

    // Missing required group -> 400
    const missingReq = await pub.post(`/api/public/menus/${restaurant.slug}/orders`, {
      ...baseOrder,
      clientOrderId: crypto.randomUUID(),
      expectedTotalCents: 1_300_000,
      items: [{ productId: prod.id, variantId: dobleId, quantity: 1 }],
    });
    expect(missingReq.status).toBe(400);

    // Addon from unassigned group (otherProd has no groups) -> 400
    const unassigned = await pub.post(`/api/public/menus/${restaurant.slug}/orders`, {
      ...baseOrder,
      clientOrderId: crypto.randomUUID(),
      expectedTotalCents: 450_000,
      items: [{ productId: otherProd.id, quantity: 1, addons: [{ addonId: cheddarId, quantity: 1 }] }],
    });
    expect(unassigned.status).toBe(400);

    // Sold-out addon -> 409
    const soldOut = await pub.post(`/api/public/menus/${restaurant.slug}/orders`, {
      ...baseOrder,
      clientOrderId: crypto.randomUUID(),
      expectedTotalCents: 1_500_000,
      items: [{ productId: prod.id, variantId: dobleId, quantity: 1, addons: [{ addonId: agotadaId, quantity: 1 }] }],
    });
    expect(soldOut.status).toBe(409);

    // Valid order: Doble ($13.000) + Coca ($2.000) + 2x Cheddar ($1.000) = $16.000 * 2 = $32.000
    const validRes = await pub.post(`/api/public/menus/${restaurant.slug}/orders`, {
      ...baseOrder,
      clientOrderId: crypto.randomUUID(),
      expectedTotalCents: 3_200_000,
      items: [
        {
          productId: prod.id,
          variantId: dobleId,
          quantity: 2,
          addons: [
            { addonId: cocaId, quantity: 1 },
            { addonId: cheddarId, quantity: 2 },
          ],
        },
      ],
    });
    expect(validRes.status).toBe(201);
    const created = (await validRes.json()) as { order: { number: number; items: Array<{ options: unknown }> } };
    expect(created.order.items[0]!.options).toEqual([
      { kind: "addon", group: "ELEGÍ TU BEBIDA", name: "Coca", quantity: 1, includedQty: 0, extraPriceCents: 200_000 },
      { kind: "addon", group: "AGREGÁ DIP", name: "Cheddar", quantity: 2, includedQty: 0, extraPriceCents: 50_000 },
    ]);

    // Mark order delivered & paid and verify addonSales report counts them!
    await env.DB.prepare(
      "UPDATE orders SET status = 'delivered', payment_status = 'paid' WHERE restaurant_id = ? AND number = ?",
    )
      .bind(restaurant.id, created.order.number)
      .run();
    const from = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const to = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const reportRes = await client.get(`/api/reports/sales?from=${from}&to=${to}`);
    expect(reportRes.status).toBe(200);
    const sales = (await reportRes.json()) as SalesReport;
    expect(sales.widgets.addons).toEqual(
      expect.arrayContaining([
        { name: "Cheddar", units: 4, revenueCents: 200_000 },
        { name: "Coca", units: 2, revenueCents: 400_000 },
      ]),
    );

    // Downgrade to Basic -> public menu hides all addon groups (23b open decision)
    await env.DB.prepare("UPDATE owner_accounts SET plan = 'basic' WHERE id = (SELECT account_id FROM restaurants WHERE id = ?)")
      .bind(restaurant.id)
      .run();
    const basicMenu = (await (await new Client().get(`/api/public/menus/${restaurant.slug}`)).json()) as PublicMenu;
    expect(basicMenu.restaurant.addonGroups).toEqual([]);
    expect(basicMenu.categories[0]!.products[0]!.addonGroupIds).toEqual([]);
  });
});
