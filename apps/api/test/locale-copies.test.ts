import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  PLAN_LIMITS,
  type Catalog,
  type CustomerTag,
  type DeliveryZoneList,
  type MenuCopyCounts,
  type MenuExportResponse,
  type OrderMessageTemplateList,
  type Product,
  type ProductCopyResponse,
  type Restaurant,
  type Role,
  type StoreLocation,
  type StoreSettings,
  type TransferTargetsResponse,
} from "@menucito/shared";
import { keyFromPublicPath } from "../src/storage/media";
import { TEST_PASSWORD, errorCode, ownerWithRestaurant, signedInClient, unique, type Client, type OwnerFixture } from "./helpers";

async function setAccount(restaurantId: string, plan: "basic" | "pro", maxLocalesOverride: number | null = null) {
  await env.DB.prepare(
    "UPDATE owner_accounts SET plan = ?, max_locales_override = ? WHERE id = (SELECT account_id FROM restaurants WHERE id = ?)",
  )
    .bind(plan, maxLocalesOverride, restaurantId)
    .run();
}

/** Valid minimal RIFF/WEBP header padded to 64 bytes. */
function webpFile(name = "img.webp"): FormData {
  const bytes = new Uint8Array(64);
  bytes.set(new TextEncoder().encode("RIFF"), 0);
  bytes[4] = 56;
  bytes.set(new TextEncoder().encode("WEBP"), 8);
  bytes.set(new TextEncoder().encode("VP8 "), 12);
  const form = new FormData();
  form.append("file", new File([bytes], name, { type: "image/webp" }));
  return form;
}

async function addLocale(owner: OwnerFixture, name: string, copyFrom?: unknown): Promise<Restaurant> {
  const res = await owner.client.post("/api/restaurants", {
    name,
    slug: `loc-${unique()}`,
    whatsapp: "11 1234-5678",
    ...(copyFrom ? { copyFrom } : {}),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as Restaurant;
}

const headersFor = (restaurantId: string) => ({ "X-Restaurant-Id": restaurantId });

async function getCatalog(client: Client, restaurantId: string): Promise<Catalog> {
  const res = await client.request("/api/categories", { headers: headersFor(restaurantId) });
  expect(res.status).toBe(200);
  return (await res.json()) as Catalog;
}

describe("20b: copyFrom when creating a locale", () => {
  it("copies selected sections and R2 media with distinct keys while excluding address, customers, orders and cash", async () => {
    const owner = await ownerWithRestaurant();
    await setAccount(owner.restaurantId, "pro");

    // 1. Appearance (logo, cover, colors, description)
    const logoRes = await owner.client.request("/api/restaurants/me/logo", { method: "PUT", body: webpFile("logo.webp") });
    expect(logoRes.status).toBe(200);
    const { logoUrl: srcLogo } = (await logoRes.json()) as { logoUrl: string };

    const coverRes = await owner.client.request("/api/restaurants/me/cover", { method: "PUT", body: webpFile("cover.webp") });
    expect(coverRes.status).toBe(200);
    const { coverUrl: srcCover } = (await coverRes.json()) as { coverUrl: string };

    expect(
      (
        await owner.client.patch("/api/restaurants/me/appearance", {
          description: "Hamburguesas smash",
          bgColor: "#1c1917",
          primaryColor: "#16a34a",
        })
      ).status,
    ).toBe(200);

    // 2. Hours
    expect(
      (
        await owner.client.put("/api/restaurants/me/hours", {
          slots: [{ weekday: 5, opensAt: 1140, closesAt: 1380, fulfillment: "all" }],
        })
      ).status,
    ).toBe(200);

    // 3. Payments & Order settings
    expect(
      (
        await owner.client.patch("/api/restaurants/me/settings", {
          acceptOrdersOutsideHours: true,
          minOrderCents: 500_000,
          shippingCents: 150_000,
          paymentMethods: [
            { method: "cash", enabled: true },
            { method: "transfer", enabled: true, alias: "ebburger.mp", holderName: "EbBurger SA" },
            { method: "split", enabled: true },
          ],
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await owner.client.put("/api/order-messages", {
          templates: [{ fulfillment: "delivery", targetStatus: "preparing", body: "Marchando {nombre}!" }],
        })
      ).status,
    ).toBe(200);

    // 4. Delivery location (must NOT copy address/coords) & zones (copies when checked)
    expect(
      (
        await owner.client.put("/api/restaurants/me/location", {
          deliveryMode: "zones",
          address: "Corrientes 1234, CABA",
          addressNotes: "Local A",
          lat: -34.6037,
          lng: -58.3816,
          placeId: "place-1",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await owner.client.put("/api/restaurants/me/delivery-zones", {
          zones: [{ name: "Centro", color: "#C2410C", active: true, shape: "radius", radiusM: 2500, pricing: "fixed", priceCents: 120_000 }],
        })
      ).status,
    ).toBe(200);

    // 5. Customer tag + actual customer + cash session (only tags may copy, never customers/orders/cash)
    expect((await owner.client.post("/api/customer-tags", { name: "VIP", color: "amber" })).status).toBe(201);
    expect((await owner.client.post("/api/cash-sessions", { openingCashCents: 50_000, openingTransferCents: 0 })).status).toBe(201);

    // 6. Menu: featured category + product with photo and ingredients + manual order (creates a customer & order)
    const cat = (await (await owner.client.post("/api/categories", { name: "Hamburguesas" })).json()) as { id: string };
    expect((await owner.client.put(`/api/categories/${cat.id}/featured`, { featured: true })).status).toBe(204);
    const prod = (await (
      await owner.client.post("/api/products", {
        categoryId: cat.id,
        name: "Clásica",
        description: "Con queso",
        priceCents: 900_000,
      })
    ).json()) as Product;
    const photoRes = await owner.client.request(`/api/products/${prod.id}/photo`, { method: "PUT", body: webpFile() });
    expect(photoRes.status).toBe(200);
    const { imageUrl: srcPhoto } = (await photoRes.json()) as { imageUrl: string };
    expect(
      (
        await owner.client.put(`/api/products/${prod.id}/ingredients`, {
          ingredients: [{ name: "Bacon", includedQty: 1, minQty: 0, maxQty: 2, extraPriceCents: 100_000 }],
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await owner.client.post("/api/orders", {
          source: "local",
          clientOrderId: crypto.randomUUID(),
          customer: { name: "Cliente 1", phone: "11 4444-5555" },
          fulfillment: "takeaway",
          paymentMethod: "cash",
          expectedTotalCents: 900_000,
          items: [{ productId: prod.id, quantity: 1 }],
        })
      ).status,
    ).toBe(201);

    // Create Local 2 copying all 7 items.
    const local2 = await addLocale(owner, "Zona 2", {
      restaurantId: owner.restaurantId,
      items: ["menu", "hours", "appearance", "payments", "orderSettings", "deliveryZones", "customerTags"],
    });

    // Appearance copied with distinct R2 keys.
    expect(local2.description).toBe("Hamburguesas smash");
    expect(local2.bgColor).toBe("#1C1917");
    expect(local2.primaryColor).toBe("#16A34A");
    expect(local2.logoUrl).toBeTruthy();
    expect(local2.logoUrl).not.toBe(srcLogo);
    expect(local2.coverUrl).toBeTruthy();
    expect(local2.coverUrl).not.toBe(srcCover);

    const h2 = headersFor(local2.id);

    // Menu copied with featured, ingredients and distinct R2 photo key.
    const cat2 = await getCatalog(owner.client, local2.id);
    expect(cat2.categories).toHaveLength(1);
    expect(cat2.categories[0]).toMatchObject({ name: "Hamburguesas", featured: true });
    const copiedProd = cat2.categories[0]!.products[0]!;
    expect(copiedProd).toMatchObject({
      name: "Clásica",
      description: "Con queso",
      priceCents: 900_000,
      ingredients: [{ name: "Bacon", includedQty: 1, minQty: 0, maxQty: 2, extraPriceCents: 100_000 }],
    });
    expect(copiedProd.imageUrl).toBeTruthy();
    expect(copiedProd.imageUrl).not.toBe(srcPhoto);

    // Deleting source product photo leaves copied product photo intact in R2!
    expect((await owner.client.delete(`/api/products/${prod.id}/photo`)).status).toBe(204);
    expect(await env.MEDIA.head(keyFromPublicPath(srcPhoto)!)).toBeNull();
    expect(await env.MEDIA.head(keyFromPublicPath(copiedProd.imageUrl!)!)).not.toBeNull();

    // Hours, payments, orderSettings, zones, tags copied.
    const hours2 = (await (await owner.client.request("/api/restaurants/me/hours", { headers: h2 })).json()) as {
      slots: unknown[];
    };
    expect(hours2.slots).toEqual([{ weekday: 5, opensAt: 1140, closesAt: 1380, fulfillment: "all" }]);

    const settings2 = (await (await owner.client.request("/api/restaurants/me/settings", { headers: h2 })).json()) as StoreSettings;
    expect(settings2).toMatchObject({
      acceptOrdersOutsideHours: true,
      minOrderCents: 500_000,
      shippingCents: 150_000,
    });
    expect(settings2.paymentMethods.find((m) => m.method === "transfer")).toMatchObject({
      enabled: true,
      alias: "ebburger.mp",
      holderName: "EbBurger SA",
    });

    const msgs2 = (await (await owner.client.request("/api/order-messages", { headers: h2 })).json()) as OrderMessageTemplateList;
    expect(msgs2.templates).toEqual([{ fulfillment: "delivery", targetStatus: "preparing", body: "Marchando {nombre}!" }]);

    const zones2 = (await (await owner.client.request("/api/restaurants/me/delivery-zones", { headers: h2 })).json()) as DeliveryZoneList;
    expect(zones2.zones).toHaveLength(1);
    expect(zones2.zones[0]).toMatchObject({ name: "Centro", priceCents: 120_000 });

    // Address & coordinates were NOT copied!
    const loc2 = (await (await owner.client.request("/api/restaurants/me/location", { headers: h2 })).json()) as StoreLocation;
    expect(loc2).toMatchObject({ address: null, addressNotes: null, lat: null, lng: null, placeId: null });

    const tags2 = (await (await owner.client.request("/api/customer-tags", { headers: h2 })).json()) as CustomerTag[];
    expect(tags2).toMatchObject([{ name: "VIP", color: "amber" }]);

    // Customers, orders and cash were NOT copied!
    const cust2 = (await (await owner.client.request("/api/customers", { headers: h2 })).json()) as { total: number };
    expect(cust2.total).toBe(0);
    const ord2 = (await (await owner.client.request("/api/orders", { headers: h2 })).json()) as { orders: unknown[] };
    expect(ord2.orders).toHaveLength(0);
    const cash2 = (await (await owner.client.request("/api/cash-sessions/current", { headers: h2 })).json()) as { session: unknown };
    expect(cash2.session).toBeNull();
  });

  it("answers 404 when copyFrom points to another account's locale, creating nothing", async () => {
    const owner = await ownerWithRestaurant();
    const other = await ownerWithRestaurant();
    await setAccount(owner.restaurantId, "pro");

    const res = await owner.client.post("/api/restaurants", {
      name: "Zona 2",
      slug: `z2-${unique()}`,
      whatsapp: "11 1234-5678",
      copyFrom: { restaurantId: other.restaurantId, items: ["menu"] },
    });
    expect(res.status).toBe(404);
    expect(await errorCode(res)).toBe("RESTAURANT_NOT_FOUND");
  });
});

describe("20b: menu import, export, copy-to and transfer-targets", () => {
  it("imports with skip and update (preserving sold-out and order) and exports to two locales", async () => {
    const owner = await ownerWithRestaurant();
    await setAccount(owner.restaurantId, "pro", 3);
    const local2 = await addLocale(owner, "Zona 2");
    const local3 = await addLocale(owner, "Zona 3");

    // Seed Local 1 (source): Hamburguesas -> [Clásica ($10k, photo), Crispy ($12k)]
    const l1Cat = (await (await owner.client.post("/api/categories", { name: "Hamburguesas" })).json()) as { id: string };
    const l1Clasica = (await (
      await owner.client.post("/api/products", {
        categoryId: l1Cat.id,
        name: "Clásica",
        description: "Nueva receta",
        priceCents: 1_000_000,
      })
    ).json()) as Product;
    await owner.client.request(`/api/products/${l1Clasica.id}/photo`, { method: "PUT", body: webpFile() });
    await owner.client.post("/api/products", {
      categoryId: l1Cat.id,
      name: "Crispy",
      description: "Crocante",
      priceCents: 1_200_000,
    });

    // Seed Local 2 (target): Hamburguesas -> [Especial (pos 0), Clasica (pos 1, $7k, sold-out)]
    const h2 = headersFor(local2.id);
    const l2Cat = (await (
      await owner.client.request("/api/categories", {
        method: "POST",
        headers: h2,
        body: JSON.stringify({ name: "hamburguesas" }),
      })
    ).json()) as { id: string };
    await owner.client.request("/api/products", {
      method: "POST",
      headers: h2,
      body: JSON.stringify({ categoryId: l2Cat.id, name: "Especial", priceCents: 800_000 }),
    });
    await owner.client.request("/api/products", {
      method: "POST",
      headers: h2,
      body: JSON.stringify({
        categoryId: l2Cat.id,
        name: "Clasica",
        description: "Vieja",
        priceCents: 700_000,
        available: false,
      }),
    });

    // 1. Import into Local 2 with `skip`: Clasica stays $7k & sold-out, Crispy is added at position 2.
    const skipRes = await owner.client.request("/api/menu/import", {
      method: "POST",
      headers: h2,
      body: JSON.stringify({
        fromRestaurantId: owner.restaurantId,
        categoryIds: [l1Cat.id],
        onConflict: "skip",
      }),
    });
    expect(skipRes.status).toBe(200);
    expect((await skipRes.json()) as MenuCopyCounts).toEqual({
      categoriesCreated: 0,
      productsCreated: 1,
      productsUpdated: 0,
      productsSkipped: 1,
    });

    let cat2 = await getCatalog(owner.client, local2.id);
    expect(cat2.categories[0]!.products.map((p) => ({ name: p.name, priceCents: p.priceCents, available: p.available }))).toEqual([
      { name: "Especial", priceCents: 800_000, available: true },
      { name: "Clasica", priceCents: 700_000, available: false },
      { name: "Crispy", priceCents: 1_200_000, available: true },
    ]);

    // 2. Import into Local 2 with `update`: Clasica updates to $10k + "Nueva receta" + photo, keeping available=false and position 1!
    const updRes = await owner.client.request("/api/menu/import", {
      method: "POST",
      headers: h2,
      body: JSON.stringify({
        fromRestaurantId: owner.restaurantId,
        categoryIds: [l1Cat.id],
        onConflict: "update",
      }),
    });
    expect(updRes.status).toBe(200);
    expect((await updRes.json()) as MenuCopyCounts).toEqual({
      categoriesCreated: 0,
      productsCreated: 0,
      productsUpdated: 2,
      productsSkipped: 0,
    });

    cat2 = await getCatalog(owner.client, local2.id);
    expect(cat2.categories[0]!.products[0]!.name).toBe("Especial");
    expect(cat2.categories[0]!.products[1]).toMatchObject({
      name: "Clasica",
      description: "Nueva receta",
      priceCents: 1_000_000,
      available: false,
      position: 1,
    });
    expect(cat2.categories[0]!.products[1]!.imageUrl).toContain(`products/${local2.id}/`);

    // 3. Export a new category "Papas" from Local 1 to BOTH Local 2 and Local 3 at once.
    const papasCat = (await (await owner.client.post("/api/categories", { name: "Papas" })).json()) as { id: string };
    await owner.client.post("/api/products", { categoryId: papasCat.id, name: "Papas Fritas", priceCents: 400_000 });

    const expRes = await owner.client.post("/api/menu/export", {
      toRestaurantIds: [local2.id, local3.id],
      categoryIds: [papasCat.id],
      onConflict: "skip",
    });
    expect(expRes.status).toBe(200);
    const expBody = (await expRes.json()) as MenuExportResponse;
    expect(expBody.results).toEqual([
      { restaurantId: local2.id, name: "Zona 2", categoriesCreated: 1, productsCreated: 1, productsUpdated: 0, productsSkipped: 0 },
      { restaurantId: local3.id, name: "Zona 3", categoriesCreated: 1, productsCreated: 1, productsUpdated: 0, productsSkipped: 0 },
    ]);

    expect((await getCatalog(owner.client, local2.id)).categories.map((c) => c.name)).toEqual(["hamburguesas", "Papas"]);
    expect((await getCatalog(owner.client, local3.id)).categories.map((c) => c.name)).toEqual(["Papas"]);

    // 4. `transfer-targets` without and with `productId`.
    const generalTargets = (await (
      await owner.client.get("/api/menu/transfer-targets")
    ).json()) as TransferTargetsResponse;
    expect(generalTargets.targets).toMatchObject([
      { id: local2.id, status: "ok", productCount: 4 },
      { id: local3.id, status: "ok", productCount: 1 },
    ]);

    const productTargets = (await (
      await owner.client.get(`/api/menu/transfer-targets?productId=${l1Clasica.id}`)
    ).json()) as TransferTargetsResponse;
    expect(productTargets.targets).toMatchObject([
      { id: local2.id, status: "exists", duplicateName: "Clásica (2)" },
      { id: local3.id, status: "missingCategory", missingCategoryName: "Hamburguesas" },
    ]);

    // 5. `copy-to`: duplicate into Local 2 -> "Clásica (2)", and create missing category in Local 3.
    const dupCopy = await owner.client.post(`/api/products/${l1Clasica.id}/copy-to`, {
      restaurantId: local2.id,
      onConflict: "duplicate",
    });
    expect(dupCopy.status).toBe(200);
    expect((await dupCopy.json()) as ProductCopyResponse).toMatchObject({
      restaurantId: local2.id,
      action: "created",
      productName: "Clásica (2)",
      categoryCreated: false,
    });

    const missingCatCopy = await owner.client.post(`/api/products/${l1Clasica.id}/copy-to`, {
      restaurantId: local3.id,
    });
    expect(missingCatCopy.status).toBe(200);
    expect((await missingCatCopy.json()) as ProductCopyResponse).toMatchObject({
      restaurantId: local3.id,
      action: "created",
      productName: "Clásica",
      categoryCreated: true,
    });
  });

  it("answers 404 for inaccessible target locales and 403 PLAN_LIMIT without partial writes when maxProducts is exceeded", async () => {
    const owner = await ownerWithRestaurant();
    const stranger = await ownerWithRestaurant();
    await setAccount(owner.restaurantId, "basic", 3);
    const local2 = await addLocale(owner, "Zona 2");
    const local3 = await addLocale(owner, "Zona 3");

    // Staff member with access ONLY to Local 1 (not Local 2).
    const role = (await (
      await owner.client.post("/api/roles", { name: "Editor", permissions: ["menu.view", "menu.edit"] })
    ).json()) as Role;
    const staffEmail = `editor${unique()}@example.com`;
    await owner.client.post("/api/members", {
      firstName: "Ana",
      lastName: "Menú",
      email: staffEmail,
      password: TEST_PASSWORD,
      roleId: role.id,
      allLocales: false,
      restaurantIds: [owner.restaurantId],
    });
    const staff = await signedInClient(staffEmail);

    const cat1 = (await (await owner.client.post("/api/categories", { name: "Combos" })).json()) as { id: string };
    const p1 = (await (
      await owner.client.post("/api/products", { categoryId: cat1.id, name: "Combo 1", priceCents: 500_000 })
    ).json()) as Product;
    await owner.client.post("/api/products", { categoryId: cat1.id, name: "Combo 2", priceCents: 600_000 });

    // Staff cannot see or export/copy-to Local 2 (404), and owner cannot target stranger's locale (404).
    const staffTargets = (await (await staff.get("/api/menu/transfer-targets")).json()) as TransferTargetsResponse;
    expect(staffTargets.targets).toHaveLength(0);

    expect(
      (await staff.post("/api/menu/export", { toRestaurantIds: [local2.id], categoryIds: [cat1.id], onConflict: "skip" }))
        .status,
    ).toBe(404);
    expect((await staff.post(`/api/products/${p1.id}/copy-to`, { restaurantId: local2.id })).status).toBe(404);
    expect((await owner.client.post(`/api/products/${p1.id}/copy-to`, { restaurantId: stranger.restaurantId })).status).toBe(
      404,
    );

    // Fill Local 3 to `maxProducts - 1` (39 on basic) and export 2 products to [Local 2, Local 3]:
    // Local 3 exceeds 40, so the whole export fails with 403 PLAN_LIMIT and Local 2 stays empty too!
    const limit = PLAN_LIMITS.basic.maxProducts!;
    const l3Cat = (await (
      await owner.client.request("/api/categories", {
        method: "POST",
        headers: headersFor(local3.id),
        body: JSON.stringify({ name: "Base" }),
      })
    ).json()) as { id: string };
    const now = Date.now();
    const stmt = env.DB.prepare(
      "INSERT INTO products (id, restaurant_id, category_id, name, price_cents, position, created_at, updated_at) VALUES (?, ?, ?, ?, 100, ?, ?, ?)",
    );
    await env.DB.batch(
      Array.from({ length: limit - 1 }, (_, i) => stmt.bind(crypto.randomUUID(), local3.id, l3Cat.id, `Item ${i}`, i, now, now)),
    );

    const overExport = await owner.client.post("/api/menu/export", {
      toRestaurantIds: [local2.id, local3.id],
      categoryIds: [cat1.id],
      onConflict: "skip",
    });
    expect(overExport.status).toBe(403);
    expect(await errorCode(overExport)).toBe("PLAN_LIMIT");

    // Zero partial writes on Local 2 or Local 3!
    expect((await getCatalog(owner.client, local2.id)).categories).toHaveLength(0);
    expect((await getCatalog(owner.client, local3.id)).usage.products).toBe(limit - 1);
  });
});
