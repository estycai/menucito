import type { PublicMenu } from "@menucito/shared";
import { describe, expect, it, vi } from "vitest";
import { initials } from "./initials";
import { assetUrl, resolveMenu, responseFor, storeWhatsapp } from "./menu";
import { toCatalog } from "./catalog";

const API = "http://127.0.0.1:8787";
const menu: PublicMenu = {
  restaurant: {
    name: "Lo de Marta",
    slug: "lo-de-marta",
    whatsapp: null,
    logoUrl: null,
    delivery: true,
    takeaway: true,
    coverUrl: null,
    description: "",
    colors: { background: "#F7F5F2", primary: "#C2410C" },
    acceptingOrders: true,
    hours: [],
    acceptOrdersOutsideHours: false,
    minOrderCents: null,
    shippingCents: 0,
    deliveryMode: "flat",
    location: null,
    paymentMethods: [{ method: "cash", alias: null, holderName: null }],
    addonGroups: [],
  },
  featured: null,
  categories: [],
  ordersLimitReached: false,
  poweredByBadge: false,
  hasCoupons: false,
};

const respond = (status: number, body: unknown = {}) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }) as Response) as unknown as typeof fetch;

describe("storeWhatsapp", () => {
  it("reads the store number when the API publishes it", () => {
    expect(storeWhatsapp(menu)).toBeNull();
    expect(storeWhatsapp({ ...menu, restaurant: { ...menu.restaurant, whatsapp: "5491112345678" } })).toBe(
      "5491112345678",
    );
  });
});

describe("assetUrl", () => {
  it("prefixes the API origin and tolerates a trailing slash", () => {
    expect(assetUrl(API, "/api/media/logos/a.webp")).toBe(`${API}/api/media/logos/a.webp`);
    expect(assetUrl(`${API}/`, "/api/media/logos/a.webp")).toBe(`${API}/api/media/logos/a.webp`);
  });

  it("returns null without a path", () => {
    expect(assetUrl(API, null)).toBeNull();
  });
});

describe("resolveMenu", () => {
  it.each(["api", "app", "precios", "a_b", "ab", "favicon.ico", "API", "A_B"])(
    "answers not-found for %s without calling the API",
    async (slug) => {
      const fetchImpl = respond(200, menu);
      expect(await resolveMenu(slug, API, fetchImpl)).toEqual({ status: "not-found" });
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it("redirects an uppercase slug to the lowercase one without calling the API", async () => {
    const fetchImpl = respond(200, menu);
    expect(await resolveMenu("Lo-De-Marta", API, fetchImpl)).toEqual({ status: "redirect", slug: "lo-de-marta" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns the menu on 200", async () => {
    const fetchImpl = respond(200, menu);
    expect(await resolveMenu("lo-de-marta", API, fetchImpl)).toEqual({ status: "ok", menu });
    expect(fetchImpl).toHaveBeenCalledWith(
      `${API}/api/public/menus/lo-de-marta`,
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("answers paused, with who the locale is, when a downgrade paused it", async () => {
    const fetchImpl = respond(200, { paused: true, name: "Lo de Marta", logoUrl: "/api/media/logos/a.webp" });
    expect(await resolveMenu("lo-de-marta", API, fetchImpl)).toEqual({
      status: "paused",
      name: "Lo de Marta",
      logoUrl: "/api/media/logos/a.webp",
    });
  });

  it("answers not-found when the API does", async () => {
    expect(await resolveMenu("lo-de-marta", API, respond(404))).toEqual({ status: "not-found" });
  });

  it.each([500, 502, 503, 400])("answers unavailable on HTTP %i", async (status) => {
    expect(await resolveMenu("lo-de-marta", API, respond(status))).toEqual({ status: "unavailable" });
  });

  it("answers unavailable when the API cannot be reached", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await resolveMenu("lo-de-marta", API, fetchImpl)).toEqual({ status: "unavailable" });
  });
});

describe("responseFor", () => {
  it("caches a menu briefly and never caches an error", () => {
    expect(responseFor({ status: "ok", menu })).toEqual({ status: 200, cacheControl: "private, no-cache" });
    expect(responseFor({ status: "not-found" })).toEqual({ status: 404, cacheControl: "no-store" });
    expect(responseFor({ status: "unavailable" })).toEqual({ status: 503, cacheControl: "no-store" });
  });
});

describe("toCatalog", () => {
  it("lists every product, sold out ones included, with only what the cart needs", () => {
    const variants = [{ id: "v1", name: "Simple", priceCents: 900_000, available: true }];
    const catalog = toCatalog({
      ...menu,
      categories: [
        {
          name: "Comidas",
          products: [
            { id: "p1", name: "Burger", description: "x", priceCents: 900_000, imageUrl: "/a", available: true, variants, addonGroupIds: [] },
            { id: "p2", name: "Flan", description: "", priceCents: 300_000, imageUrl: null, available: false, variants: [], addonGroupIds: [] },
          ],
        },
        { name: "Bebidas", products: [{ id: "p3", name: "Coca", description: "", priceCents: 1, imageUrl: null, available: true, variants: [], addonGroupIds: [] }] },
      ],
    });
    expect(catalog.map((product) => product.id)).toEqual(["p1", "p2", "p3"]);
    expect(catalog[0]).toEqual({ id: "p1", name: "Burger", priceCents: 900_000, available: true, variants, addonGroupIds: [] });
    expect(catalog[1]?.available).toBe(false);
  });

  it("includes the featured products, which are not repeated in the categories", () => {
    const product = { description: "", priceCents: 1, imageUrl: null, available: true, variants: [], addonGroupIds: [] };
    const catalog = toCatalog({
      ...menu,
      featured: { name: "Promos", products: [{ id: "f1", name: "Combo", ...product }] },
      categories: [{ name: "Bebidas", products: [{ id: "p3", name: "Coca", ...product }] }],
    });
    expect(catalog.map((item) => item.id)).toEqual(["f1", "p3"]);
  });
});

describe("initials", () => {
  it("uses the first letter of the first and last words", () => {
    expect(initials("Lo de Marta")).toBe("LM");
    expect(initials("pizzeria")).toBe("P");
    expect(initials("  ")).toBe("");
  });
});
