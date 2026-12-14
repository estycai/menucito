import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Category, Product, PublicMenu, Restaurant } from "@menucito/shared";
import { Client, captureEmails } from "./helpers";

let sink: ReturnType<typeof captureEmails>;
beforeEach(() => {
  sink = captureEmails();
});
afterEach(() => sink.restore());

let counter = 0;
const unique = () => `${Date.now()}${counter++}`;

async function owner(plan: "basic" | "pro" = "pro") {
  const email = `variants${unique()}@example.com`;
  await new Client().post("/api/auth/sign-up/email", { name: "Marta", email, password: "password-123", callbackURL: "/" });
  const client = new Client();
  await client.open(sink.last().link);
  const res = await client.post("/api/restaurants", {
    name: "Burger Co",
    slug: `burger-${unique()}`,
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

describe("23a: product variants", () => {
  it("creates, replaces and cascades variants, keeping products.price_cents equal to the cheapest visible available variant", async () => {
    const { client, restaurant } = await owner("pro");
    const cat = await createCategory(client, "Hamburguesas");

    const createRes = await client.post("/api/products", {
      categoryId: cat.id,
      name: "CHEESE CO",
      variants: [
        { name: "Simple", priceCents: 1_009_900, costCents: 300_000, visible: true, available: true },
        { name: "Doble", priceCents: 1_379_900, costCents: 450_000, visible: true, available: true },
        { name: "Secreta", priceCents: 500_000, costCents: 100_000, visible: false, available: true },
      ],
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as Product;
    expect(created.priceCents).toBe(1_009_900);
    expect(created.variants.map((v) => v.name)).toEqual(["Simple", "Doble", "Secreta"]);
    expect(created.variants[0]!.costCents).toBe(300_000);

    // Public menu omits hidden variants and never leaks costCents
    const pubRes = await new Client().get(`/api/public/menus/${restaurant.slug}`);
    expect(pubRes.status).toBe(200);
    const menu = (await pubRes.json()) as PublicMenu;
    const pubProduct = menu.categories[0]!.products[0]!;
    expect(pubProduct.variants.map((v) => v.name)).toEqual(["Simple", "Doble"]);
    expect(JSON.stringify(pubProduct)).not.toContain("costCents");
    expect(JSON.stringify(pubProduct)).not.toContain("Secreta");

    // Replacing variants updates price_cents and preserves kept variant ids
    const keptId = created.variants[1]!.id;
    const patchRes = await client.request(`/api/products/${created.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        variants: [
          { id: keptId, name: "Doble", priceCents: 1_420_000, costCents: 450_000, visible: true, available: true },
          { name: "Triple", priceCents: 1_650_000, visible: true, available: false },
        ],
      }),
    });
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as Product;
    expect(updated.priceCents).toBe(1_420_000);
    expect(updated.variants[0]!.id).toBe(keptId);
    expect(updated.variants).toHaveLength(2);

    // Deleting product cascades variants
    expect((await client.delete(`/api/products/${created.id}`)).status).toBe(204);
    const count = await env.DB.prepare("SELECT count(*) AS n FROM product_variants WHERE product_id = ?")
      .bind(created.id)
      .first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it("rejects invalid variants (duplicate name, 21 variants, price 0) and blocks writing on Basic (403 PLAN_FEATURE)", async () => {
    const { client } = await owner("pro");
    const cat = await createCategory(client, "Hamburguesas");

    // Duplicate name ignoring case
    const dupRes = await client.post("/api/products", {
      categoryId: cat.id,
      name: "Burger",
      variants: [
        { name: "Simple", priceCents: 100_000 },
        { name: " simple ", priceCents: 120_000 },
      ],
    });
    expect(dupRes.status).toBe(422);

    // 21 variants
    const twentyOne = Array.from({ length: 21 }, (_, i) => ({ name: `V${i}`, priceCents: 100_000 }));
    const tooManyRes = await client.post("/api/products", {
      categoryId: cat.id,
      name: "Burger",
      variants: twentyOne,
    });
    expect(tooManyRes.status).toBe(422);

    // Price 0
    const zeroRes = await client.post("/api/products", {
      categoryId: cat.id,
      name: "Burger",
      variants: [{ name: "Simple", priceCents: 0 }],
    });
    expect(zeroRes.status).toBe(422);

    // Basic plan -> 403 PLAN_FEATURE
    const basic = await owner("basic");
    const basicCat = await createCategory(basic.client, "Hamburguesas");
    const basicCreate = await basic.client.post("/api/products", {
      categoryId: basicCat.id,
      name: "Burger",
      variants: [{ name: "Simple", priceCents: 100_000 }],
    });
    expect(basicCreate.status).toBe(403);
    expect(((await basicCreate.json()) as { error: { code: string } }).error.code).toBe("PLAN_FEATURE");
  });

  it("validates orders with variants: missing variantId -> 400, sold-out -> 409, PRICE_CHANGED includes changes", async () => {
    const { client, restaurant } = await owner("pro");
    const cat = await createCategory(client, "Hamburguesas");
    const prodRes = await client.post("/api/products", {
      categoryId: cat.id,
      name: "CHEESE CO",
      variants: [
        { name: "Simple", priceCents: 1_000_000, visible: true, available: true },
        { name: "Doble", priceCents: 1_420_000, visible: true, available: true },
        { name: "Triple", priceCents: 1_700_000, visible: true, available: false },
      ],
    });
    expect(prodRes.status).toBe(201);
    const prod = (await prodRes.json()) as Product;
    const dobleId = prod.variants[1]!.id;
    const tripleId = prod.variants[2]!.id;

    const pub = new Client();
    const baseOrder = {
      customer: { name: "Juan", phone: "11 5555 1234", address: "Calle 1" },
      fulfillment: "delivery",
      paymentMethod: "cash",
    };

    // Missing variantId -> 400 VARIANT_REQUIRED
    const missingRes = await pub.post(`/api/public/menus/${restaurant.slug}/orders`, {
      ...baseOrder,
      clientOrderId: crypto.randomUUID(),
      expectedTotalCents: 1_000_000,
      items: [{ productId: prod.id, quantity: 1 }],
    });
    expect(missingRes.status).toBe(400);
    expect(((await missingRes.json()) as { error: { code: string } }).error.code).toBe("VARIANT_REQUIRED");

    // Sold-out variant -> 409 PRODUCT_UNAVAILABLE
    const soldOutRes = await pub.post(`/api/public/menus/${restaurant.slug}/orders`, {
      ...baseOrder,
      clientOrderId: crypto.randomUUID(),
      expectedTotalCents: 1_700_000,
      items: [{ productId: prod.id, variantId: tripleId, quantity: 1 }],
    });
    expect(soldOutRes.status).toBe(409);
    expect(((await soldOutRes.json()) as { error: { code: string } }).error.code).toBe("PRODUCT_UNAVAILABLE");

    // PRICE_CHANGED includes descriptive details.changes
    const changedRes = await pub.post(`/api/public/menus/${restaurant.slug}/orders`, {
      ...baseOrder,
      clientOrderId: crypto.randomUUID(),
      expectedTotalCents: 1_379_900,
      items: [{ productId: prod.id, variantId: dobleId, quantity: 1, expectedUnitPriceCents: 1_379_900 }],
    });
    expect(changedRes.status).toBe(409);
    const changedBody = (await changedRes.json()) as {
      error: { code: string; changes: Array<Record<string, unknown>> };
    };
    expect(changedBody.error.code).toBe("PRICE_CHANGED");
    expect(changedBody.error.changes).toEqual([
      {
        productId: prod.id,
        variantId: dobleId,
        kind: "price",
        name: "CHEESE CO · Doble",
        oldPriceCents: 1_379_900,
        newPriceCents: 1_420_000,
      },
    ]);
  });

  it("marks product unavailable in public menu when all visible variants are sold out", async () => {
    const { client, restaurant } = await owner("pro");
    const cat = await createCategory(client, "Hamburguesas");
    await client.post("/api/products", {
      categoryId: cat.id,
      name: "AGOTADA",
      variants: [{ name: "Simple", priceCents: 1_000_000, visible: true, available: false }],
    });
    const menu = (await (await new Client().get(`/api/public/menus/${restaurant.slug}`)).json()) as PublicMenu;
    expect(menu.categories[0]!.products[0]!.available).toBe(false);
  });
});
