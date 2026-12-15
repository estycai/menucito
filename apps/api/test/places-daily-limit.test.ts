import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLACES_DAILY_LIMIT_PER_RESTAURANT,
  localDateKey,
  localDayRange,
  type Category,
  type CreateOrderResponse,
  type OrderDetail,
  type OrderSummary,
  type Product,
} from "@menucito/shared";
import { createRateLimitsRepository } from "../src/repositories/rate-limits";
import { PlacesDailyLimitError } from "../src/services/errors";
import {
  PLACES_RATE_LIMIT,
  createDailyPlacesLimiter,
  createRateLimiter,
  placesDailyKey,
} from "../src/services/rate-limit";
import { Client, captureEmails, errorCode, ownerWithRestaurant } from "./helpers";

const STORE = { lat: -34.6037, lng: -58.3816 };
const CENTRO = {
  name: "Centro",
  color: "#C2410C",
  active: true,
  shape: "radius",
  radiusM: 1000,
  pricing: "fixed",
  priceCents: 50_000,
};
const BURGER_PRICE = 900_000;

let sink: ReturnType<typeof captureEmails>;
beforeEach(() => {
  sink = captureEmails();
});
afterEach(() => {
  sink.restore();
  vi.restoreAllMocks();
});

async function setupZonesStore() {
  const owner = await ownerWithRestaurant();
  const locRes = await owner.client.request("/api/restaurants/me/location", {
    method: "PUT",
    body: JSON.stringify({
      deliveryMode: "zones",
      address: "Av. Corrientes 1234, CABA",
      addressNotes: null,
      ...STORE,
      placeId: null,
    }),
  });
  expect(locRes.status).toBe(200);
  const zonesRes = await owner.client.request("/api/restaurants/me/delivery-zones", {
    method: "PUT",
    body: JSON.stringify({ zones: [CENTRO] }),
  });
  expect(zonesRes.status).toBe(200);
  const cat = (await (await owner.client.post("/api/categories", { name: "Burgers" })).json()) as Category;
  const prodRes = await owner.client.post("/api/products", {
    categoryId: cat.id,
    name: "Hamburguesa",
    priceCents: BURGER_PRICE,
    available: true,
  });
  expect(prodRes.status).toBe(201);
  const product = (await prodRes.json()) as Product;
  return { owner, product };
}

describe("24: daily Places limit per restaurant", () => {
  it("blocks the 1001st call of the day, isolates other slugs, resets next day, and warns once at 80%", async () => {
    const repo = createRateLimitsRepository(env.DB);
    // 2026-12-15 12:00:00 in Buenos Aires (UTC-3 => 15:00:00Z).
    let clock = Date.UTC(2026, 11, 15, 15, 0, 0);
    const warn = vi.fn();
    const limiter = createDailyPlacesLimiter(repo, 10, () => clock, warn);
    const ipLimiter = createRateLimiter(repo, PLACES_RATE_LIMIT, () => clock);
    const slugA = `daily-a-${Date.now()}`;
    const slugB = `daily-b-${Date.now()}`;

    for (let i = 1; i <= 10; i++) {
      await limiter.consume(slugA);
      // Interleaving the 10-minute IP limiter must never prune the daily counter.
      await ipLimiter.consume(`places:${slugA}:1.2.3.${i}`);
    }

    // 80% of 10 is 8: logged exactly once on the 8th call.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[places] daily limit 80%", { slug: slugA, date: "2026-12-15" });
    expect(await limiter.isLimitReached(slugA)).toBe(true);
    expect(await limiter.isLimitReached(slugB)).toBe(false);

    // 11th call throws PlacesDailyLimitError (429 PLACES_DAILY_LIMIT).
    await expect(limiter.consume(slugA)).rejects.toBeInstanceOf(PlacesDailyLimitError);
    // Warn still fired only once.
    expect(warn).toHaveBeenCalledTimes(1);

    // Another slug is unaffected.
    await expect(limiter.consume(slugB)).resolves.toBeUndefined();

    // Next Buenos Aires calendar day resets the counter.
    clock = Date.UTC(2026, 11, 16, 15, 0, 0);
    expect(await limiter.isLimitReached(slugA)).toBe(false);
    await expect(limiter.consume(slugA)).resolves.toBeUndefined();
  });

  it("returns 429 PLACES_DAILY_LIMIT from public places routes once the 1000-call cap is reached", async () => {
    const { owner } = await setupZonesStore();
    const slug = owner.slug;
    const today = localDateKey(Date.now());
    const [, dayEnd] = localDayRange(today);

    // Seed the daily counter right at the cap (1000).
    await env.DB.prepare("INSERT OR REPLACE INTO rate_limits (key, window_start, count) VALUES (?, ?, ?)")
      .bind(placesDailyKey(slug, today), dayEnd, PLACES_DAILY_LIMIT_PER_RESTAURANT)
      .run();

    const pub = new Client();
    const res = await pub.get(`/api/public/menus/${slug}/places/search?q=Corrientes+1234&session=6f1c2d3e-4b5a-4c6d-8e7f-001122334455`);
    expect(res.status).toBe(429);
    expect(await errorCode(res)).toBe("PLACES_DAILY_LIMIT");
  });
});

describe("24: manual address fallback and pending delivery fee", () => {
  it("rejects delivery.manual with 409 MANUAL_ADDRESS_NOT_ALLOWED below the daily cap", async () => {
    const { owner, product } = await setupZonesStore();
    const pub = new Client();
    const res = await pub.post(`/api/public/menus/${owner.slug}/orders`, {
      items: [{ productId: product.id, quantity: 1 }],
      customer: { name: "Ana", phone: "11 5555-1234", address: null },
      fulfillment: "delivery",
      paymentMethod: "cash",
      clientOrderId: crypto.randomUUID(),
      expectedTotalCents: BURGER_PRICE,
      delivery: {
        manual: true,
        formattedAddress: "Av. Santa Fe 2100, Recoleta",
        locality: "Recoleta",
        unit: "3B",
        betweenStreets: "Junín y Ayacucho",
      },
    });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("MANUAL_ADDRESS_NOT_ALLOWED");
  });

  it("accepts delivery.manual at the daily cap with shipping 0, deliveryFeePending=true, and confirms it via edit", async () => {
    const { owner, product } = await setupZonesStore();
    const slug = owner.slug;
    const today = localDateKey(Date.now());
    const [, dayEnd] = localDayRange(today);

    await env.DB.prepare("INSERT OR REPLACE INTO rate_limits (key, window_start, count) VALUES (?, ?, ?)")
      .bind(placesDailyKey(slug, today), dayEnd, PLACES_DAILY_LIMIT_PER_RESTAURANT)
      .run();

    const pub = new Client();
    const createRes = await pub.post(`/api/public/menus/${slug}/orders`, {
      items: [{ productId: product.id, quantity: 1 }],
      customer: { name: "Ana", phone: "11 5555-1234", address: null },
      fulfillment: "delivery",
      paymentMethod: "cash",
      clientOrderId: crypto.randomUUID(),
      expectedTotalCents: BURGER_PRICE,
      delivery: {
        manual: true,
        formattedAddress: "Av. Santa Fe 2100, Recoleta",
        locality: "Recoleta",
        unit: "3B",
        betweenStreets: "Junín y Ayacucho",
      },
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as CreateOrderResponse;
    expect(created.order.shippingCents).toBe(0);
    expect(created.order.deliveryFeePending).toBe(true);
    expect(created.order.totalCents).toBe(BURGER_PRICE);
    expect(decodeURIComponent(created.whatsappUrl)).toContain("Envío: a confirmar");

    // Admin list & detail expose deliveryFeePending = true.
    const listRes = await owner.client.get("/api/orders");
    expect(listRes.status).toBe(200);
    const { orders } = (await listRes.json()) as { orders: OrderSummary[] };
    expect(orders[0]?.deliveryFeePending).toBe(true);

    const detailRes = await owner.client.get(`/api/orders/${orders[0]!.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as OrderDetail;
    expect(detail.deliveryFeePending).toBe(true);
    expect(detail.shippingCents).toBe(0);

    // Owner sets the delivery fee via edit order (spec 22): flips deliveryFeePending to false and updates total.
    const newShipping = 150_000;
    const expectedTotal = BURGER_PRICE + newShipping;
    const editRes = await owner.client.put(`/api/orders/${detail.id}/items`, {
      items: [{ itemId: detail.items[0]!.id, quantity: 1 }],
      expectedUpdatedAt: detail.updatedAt,
      shippingCents: newShipping,
      expectedTotalCents: expectedTotal,
    });
    expect(editRes.status).toBe(200);
    const updated = (await editRes.json()) as OrderDetail;
    expect(updated.deliveryFeePending).toBe(false);
    expect(updated.shippingCents).toBe(newShipping);
    expect(updated.totalCents).toBe(expectedTotal);
  });
});
