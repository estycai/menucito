import { describe, expect, it } from "vitest";
import {
  menuExportSchema,
  menuImportSchema,
  nextDuplicateProductName,
  normalizeMenuName,
  planMenuCopy,
  productCopySchema,
  type MenuCopyCategory,
} from "./menu-copy";
import { DEFAULT_COPY_LOCALE_ITEMS, createLocaleSchema } from "./restaurant";

const SIMPLE_VARIANT = { name: "Simple", priceCents: 1_200_000, costCents: 400_000, visible: true, available: true };

function sampleSource(): MenuCopyCategory[] {
  return [
    {
      id: "cat-burgers",
      name: "Hamburguesas",
      featured: true,
      position: 0,
      products: [
        {
          id: "p-clasica",
          name: "Clásica Doble",
          description: "Doble medallón y cheddar",
          priceCents: 1_200_000,
          imageUrl: "/api/media/products/r1/clasica.webp",
          available: true,
          variants: [SIMPLE_VARIANT],
          position: 0,
        },
        {
          id: "p-crispy",
          name: "Crispy",
          description: "Cebolla crocante",
          priceCents: 1_350_000,
          imageUrl: null,
          available: false,
          variants: [],
          position: 1,
        },
      ],
    },
    {
      id: "cat-fries",
      name: "Papas",
      featured: false,
      position: 1,
      products: [
        {
          id: "p-cheddar",
          name: "Papas con Cheddar",
          description: "Porción grande",
          priceCents: 600_000,
          imageUrl: "/api/media/products/r1/papas.webp",
          available: true,
          variants: [],
          position: 0,
        },
      ],
    },
  ];
}

describe("normalizeMenuName", () => {
  it("strips accents, lowercases and collapses extra whitespace", () => {
    expect(normalizeMenuName("  Clásica   DÓBLE  ")).toBe("clasica doble");
    expect(normalizeMenuName("Ñoquis caseros")).toBe("noquis caseros");
    expect(normalizeMenuName("Café & Té")).toBe("cafe & te");
  });
});

describe("planMenuCopy", () => {
  it("creates missing categories, products and photo copies when target is empty", () => {
    const plan = planMenuCopy(sampleSource(), [], { onConflict: "skip" });

    expect(plan.counts).toEqual({
      categoriesCreated: 2,
      productsCreated: 3,
      productsUpdated: 0,
      productsSkipped: 0,
    });
    expect(plan.categoriesToCreate.map((c) => ({ name: c.name, position: c.position, featured: c.featured }))).toEqual([
      { name: "Hamburguesas", position: 0, featured: true },
      { name: "Papas", position: 1, featured: false },
    ]);
    expect(plan.featuredCategory).toEqual({ kind: "new", key: "cat-0" });
    expect(plan.photosToCopy).toEqual([
      { ownerKey: "create:prod-0", sourceImageUrl: "/api/media/products/r1/clasica.webp" },
      { ownerKey: "create:prod-2", sourceImageUrl: "/api/media/products/r1/papas.webp" },
    ]);
  });

  it("matches categories and products ignoring accents, casing and extra spaces, skipping conflicts with onConflict='skip'", () => {
    const target: MenuCopyCategory[] = [
      {
        id: "t-cat-1",
        name: "  hamburguesas ",
        featured: false,
        position: 3,
        products: [
          {
            id: "t-p-1",
            name: "CLASICA   doble",
            description: "Vieja",
            priceCents: 900_000,
            imageUrl: "/api/media/products/r2/old.webp",
            available: false,
            variants: [],
            position: 5,
          },
        ],
      },
    ];

    const plan = planMenuCopy(sampleSource(), target, {
      categoryIds: ["cat-burgers"],
      onConflict: "skip",
    });

    expect(plan.counts).toEqual({
      categoriesCreated: 0,
      productsCreated: 1,
      productsUpdated: 0,
      productsSkipped: 1,
    });
    expect(plan.skippedProductIds).toEqual(["p-clasica"]);
    expect(plan.productsToCreate).toEqual([
      expect.objectContaining({
        name: "Crispy",
        targetCategory: { kind: "existing", id: "t-cat-1" },
        position: 6,
      }),
    ]);
    expect(plan.photosToCopy).toEqual([]);
    // Target had no featured category, so the copied featured category becomes featured.
    expect(plan.featuredCategory).toEqual({ kind: "existing", id: "t-cat-1" });
  });

  it("updates price, description, photo, ingredients and featured with onConflict='update' without touching available or position", () => {
    const target: MenuCopyCategory[] = [
      {
        id: "t-other",
        name: "Bebidas",
        featured: true,
        position: 0,
        products: [],
      },
      {
        id: "t-burgers",
        name: "Hamburguesas",
        featured: false,
        position: 1,
        products: [
          {
            id: "t-clasica",
            name: "Clasica doble",
            description: "Vieja",
            priceCents: 800_000,
            imageUrl: "/api/media/products/r2/old.webp",
            available: false,
            variants: [],
            position: 4,
          },
        ],
      },
    ];

    const plan = planMenuCopy(sampleSource(), target, {
      categoryIds: ["cat-burgers"],
      onConflict: "update",
    });

    expect(plan.counts).toEqual({
      categoriesCreated: 0,
      productsCreated: 1,
      productsUpdated: 1,
      productsSkipped: 0,
    });
    expect(plan.productsToUpdate).toEqual([
      {
        sourceProductId: "p-clasica",
        targetProductId: "t-clasica",
        description: "Doble medallón y cheddar",
        priceCents: 1_200_000,
        sourceImageUrl: "/api/media/products/r1/clasica.webp",
        previousImageUrl: "/api/media/products/r2/old.webp",
        variants: [SIMPLE_VARIANT],
        sourceAddonGroupIds: [],
      },
    ]);
    // Notice `available` and `position` are deliberately absent from `PlannedProductUpdate`.
    expect("available" in plan.productsToUpdate[0]!).toBe(false);
    expect("position" in plan.productsToUpdate[0]!).toBe(false);
    expect(plan.featuredCategory).toEqual({ kind: "existing", id: "t-burgers" });
    expect(plan.photosToCopy).toEqual([
      { ownerKey: "update:t-clasica", sourceImageUrl: "/api/media/products/r1/clasica.webp" },
    ]);
  });

  it("duplicates conflicting products as '(2)', and '(3)' when '(2)' already exists", () => {
    const target: MenuCopyCategory[] = [
      {
        id: "t-burgers",
        name: "Hamburguesas",
        featured: true,
        position: 0,
        products: [
          {
            id: "t-1",
            name: "Clásica Doble",
            description: "",
            priceCents: 1_000_000,
            imageUrl: null,
            available: true,
            variants: [],
            position: 0,
          },
          {
            id: "t-2",
            name: "clasica doble (2)",
            description: "",
            priceCents: 1_000_000,
            imageUrl: null,
            available: true,
            variants: [],
            position: 1,
          },
        ],
      },
    ];

    const plan = planMenuCopy(sampleSource(), target, {
      categoryIds: ["cat-burgers"],
      productIds: ["p-clasica"],
      onConflict: "duplicate",
    });

    expect(plan.counts).toEqual({
      categoriesCreated: 0,
      productsCreated: 1,
      productsUpdated: 0,
      productsSkipped: 0,
    });
    expect(plan.productsToCreate[0]).toMatchObject({
      name: "Clásica Doble (3)",
      position: 2,
      targetCategory: { kind: "existing", id: "t-burgers" },
    });
    // Single-product copy never hijacks the target's featured category.
    expect(plan.featuredCategory).toBeNull();
  });

  it("nextDuplicateProductName starts at (2) and skips existing numbers", () => {
    expect(nextDuplicateProductName("Burger", new Set(["burger"]))).toBe("Burger (2)");
    expect(nextDuplicateProductName("Burger", new Set(["burger", "burger (2)"]))).toBe("Burger (3)");
  });
});

describe("20b schemas", () => {
  it("defaults copy items to all except deliveryZones and customerTags", () => {
    expect(DEFAULT_COPY_LOCALE_ITEMS).toEqual(["menu", "hours", "appearance", "payments", "orderSettings"]);
  });

  it("accepts optional copyFrom on createLocaleSchema and deduplicates items", () => {
    const parsed = createLocaleSchema.parse({
      name: "Zona 2",
      slug: "zona-2",
      whatsapp: "11 1234-5678",
      copyFrom: { restaurantId: "r1", items: ["menu", "hours", "menu"] },
    });
    expect(parsed.copyFrom).toEqual({ restaurantId: "r1", items: ["menu", "hours"] });
  });

  it("validates menuImportSchema, menuExportSchema and productCopySchema", () => {
    expect(menuImportSchema.safeParse({ fromRestaurantId: "r1", categoryIds: [], onConflict: "skip" }).success).toBe(false);
    expect(menuExportSchema.safeParse({ toRestaurantIds: [], categoryIds: ["c1"], onConflict: "update" }).success).toBe(false);
    expect(productCopySchema.parse({ restaurantId: "r2" })).toEqual({ restaurantId: "r2", onConflict: "update" });
    expect(productCopySchema.safeParse({ restaurantId: "r2", onConflict: "skip" }).success).toBe(false);
  });
});
