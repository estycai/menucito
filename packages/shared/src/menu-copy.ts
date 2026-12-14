import { z } from "zod";
import { PRODUCT_NAME_MAX_LENGTH } from "./catalog";

export interface MenuCopyVariant {
  name: string;
  priceCents: number;
  costCents: number | null;
  visible: boolean;
  available: boolean;
}

/**
 * Normalizes a category or product name for cross-locale matching: lowercase, no diacritics,
 * collapsed spaces and trimmed edges ("Clásica  Doble " === "clasica doble").
 */
export function normalizeMenuName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export interface MenuCopyProduct {
  id: string;
  name: string;
  description: string;
  priceCents: number;
  imageUrl: string | null;
  available: boolean;
  variants: readonly MenuCopyVariant[];
  addonGroupIds?: readonly string[];
  position: number;
}

export interface MenuCopyCategory {
  id: string;
  name: string;
  featured: boolean;
  position: number;
  products: readonly MenuCopyProduct[];
}

export type MenuConflictMode = "skip" | "update" | "duplicate";

export interface PlanMenuCopyOptions {
  /** Source category ids to include; when omitted, every source category is copied. */
  categoryIds?: readonly string[];
  /** Optional filter of source product ids (used by single-product "Llevar a otro local"). */
  productIds?: readonly string[];
  onConflict: MenuConflictMode;
}

export type PlannedCategoryRef = { kind: "existing"; id: string } | { kind: "new"; key: string };

export interface PlannedCategoryCreate {
  key: string;
  sourceCategoryId: string;
  name: string;
  position: number;
  featured: boolean;
}

export interface PlannedProductCreate {
  key: string;
  sourceProductId: string;
  targetCategory: PlannedCategoryRef;
  name: string;
  description: string;
  priceCents: number;
  available: boolean;
  sourceImageUrl: string | null;
  variants: MenuCopyVariant[];
  sourceAddonGroupIds: string[];
  position: number;
}

export interface PlannedProductUpdate {
  sourceProductId: string;
  targetProductId: string;
  description: string;
  priceCents: number;
  sourceImageUrl: string | null;
  previousImageUrl: string | null;
  variants: MenuCopyVariant[];
  sourceAddonGroupIds: string[];
}

export interface PlannedPhotoCopy {
  /** Ref key (`create:<key>` or `update:<targetProductId>`) of the product receiving the copied photo. */
  ownerKey: string;
  sourceImageUrl: string;
}

export interface MenuCopyCounts {
  categoriesCreated: number;
  productsCreated: number;
  productsUpdated: number;
  productsSkipped: number;
}

export interface MenuCopyPlan {
  categoriesToCreate: PlannedCategoryCreate[];
  productsToCreate: PlannedProductCreate[];
  productsToUpdate: PlannedProductUpdate[];
  skippedProductIds: string[];
  photosToCopy: PlannedPhotoCopy[];
  /** Target category that should become featured (clearing any previous featured one), or `null` to leave target's featured state as-is. */
  featuredCategory: PlannedCategoryRef | null;
  counts: MenuCopyCounts;
}

/**
 * Picks `"<name> (2)"`, `"<name> (3)"`, ... avoiding any normalized collision in `takenNames`.
 * Trims the base if needed so the suffixed name never exceeds `PRODUCT_NAME_MAX_LENGTH`.
 */
export function nextDuplicateProductName(baseName: string, takenNames: ReadonlySet<string>): string {
  const clean = baseName.trim();
  let n = 2;
  while (true) {
    const suffix = ` (${n})`;
    const candidate = `${clean.slice(0, Math.max(1, PRODUCT_NAME_MAX_LENGTH - suffix.length)).trimEnd()}${suffix}`;
    if (!takenNames.has(normalizeMenuName(candidate))) return candidate;
    n += 1;
  }
}

/**
 * Pure planner for copying categories/products between two locales (spec 20b).
 *
 * - Matches categories by `normalizeMenuName(category.name)` and creates missing ones at the end.
 * - Matches products inside the category by `normalizeMenuName(product.name)`.
 * - `skip` leaves existing products untouched; `update` overwrites price, description, photo,
 *   ingredients and featured category without touching `available` or `position`; `duplicate`
 *   appends `"<name> (2)"` (or `(3)`, ...) at the end of the category.
 */
export function planMenuCopy(
  source: readonly MenuCopyCategory[],
  target: readonly MenuCopyCategory[],
  options: PlanMenuCopyOptions,
): MenuCopyPlan {
  const categoryFilter = options.categoryIds ? new Set(options.categoryIds) : null;
  const productFilter = options.productIds ? new Set(options.productIds) : null;
  const isSingleProduct = productFilter !== null;

  const sortedSource = [...source]
    .filter((cat) => !categoryFilter || categoryFilter.has(cat.id))
    .sort((a, b) => a.position - b.position);

  const targetByNormName = new Map<string, MenuCopyCategory>();
  let nextCategoryPos = 0;
  let targetHasFeatured = false;
  for (const cat of target) {
    const key = normalizeMenuName(cat.name);
    if (!targetByNormName.has(key)) targetByNormName.set(key, cat);
    if (cat.position >= nextCategoryPos) nextCategoryPos = cat.position + 1;
    if (cat.featured) targetHasFeatured = true;
  }

  const categoriesToCreate: PlannedCategoryCreate[] = [];
  const productsToCreate: PlannedProductCreate[] = [];
  const productsToUpdate: PlannedProductUpdate[] = [];
  const skippedProductIds: string[] = [];
  const photosToCopy: PlannedPhotoCopy[] = [];
  let featuredCategory: PlannedCategoryRef | null = null;

  // Per-target-category state so multiple source categories with the same normalized name share positions & taken names.
  const categoryState = new Map<
    string,
    {
      ref: PlannedCategoryRef;
      existingByNormName: Map<string, MenuCopyProduct>;
      takenNames: Set<string>;
      nextProductPos: number;
      createdEntry?: PlannedCategoryCreate;
    }
  >();

  let newCatSeq = 0;
  let newProdSeq = 0;

  for (const sourceCat of sortedSource) {
    const sourceProducts = [...sourceCat.products]
      .filter((prod) => !productFilter || productFilter.has(prod.id))
      .sort((a, b) => a.position - b.position);

    // When filtering by `productIds`, ignore categories that hold none of the requested products.
    if (isSingleProduct && sourceProducts.length === 0) continue;

    const normCat = normalizeMenuName(sourceCat.name);
    let state = categoryState.get(normCat);
    if (!state) {
      const existingCat = targetByNormName.get(normCat);
      if (existingCat) {
        const existingByNormName = new Map<string, MenuCopyProduct>();
        const takenNames = new Set<string>();
        let nextProductPos = 0;
        for (const prod of existingCat.products) {
          const normProd = normalizeMenuName(prod.name);
          if (!existingByNormName.has(normProd)) existingByNormName.set(normProd, prod);
          takenNames.add(normProd);
          if (prod.position >= nextProductPos) nextProductPos = prod.position + 1;
        }
        state = { ref: { kind: "existing", id: existingCat.id }, existingByNormName, takenNames, nextProductPos };
      } else {
        const key = `cat-${newCatSeq++}`;
        const createdEntry: PlannedCategoryCreate = {
          key,
          sourceCategoryId: sourceCat.id,
          name: sourceCat.name.trim(),
          position: nextCategoryPos++,
          featured: false,
        };
        categoriesToCreate.push(createdEntry);
        state = {
          ref: { kind: "new", key },
          existingByNormName: new Map(),
          takenNames: new Set(),
          nextProductPos: 0,
          createdEntry,
        };
      }
      categoryState.set(normCat, state);
    }

    // Featured propagation (only for category-level copies, never when copying a single product).
    if (!isSingleProduct && sourceCat.featured && featuredCategory === null) {
      if (!targetHasFeatured || options.onConflict === "update") {
        featuredCategory = state.ref;
        if (state.createdEntry) state.createdEntry.featured = true;
      }
    }

    for (const sourceProd of sourceProducts) {
      const normProd = normalizeMenuName(sourceProd.name);
      const existingProd = state.existingByNormName.get(normProd);
      const clonedVariants = sourceProd.variants.map((v) => ({ ...v }));
      const sourceAddonGroupIds = [...(sourceProd.addonGroupIds ?? [])];

      if (!existingProd) {
        const key = `prod-${newProdSeq++}`;
        const cleanName = sourceProd.name.trim();
        state.takenNames.add(normProd);
        productsToCreate.push({
          key,
          sourceProductId: sourceProd.id,
          targetCategory: state.ref,
          name: cleanName,
          description: sourceProd.description,
          priceCents: sourceProd.priceCents,
          available: sourceProd.available,
          sourceImageUrl: sourceProd.imageUrl,
          variants: clonedVariants,
          sourceAddonGroupIds,
          position: state.nextProductPos++,
        });
        if (sourceProd.imageUrl) {
          photosToCopy.push({ ownerKey: `create:${key}`, sourceImageUrl: sourceProd.imageUrl });
        }
      } else if (options.onConflict === "skip") {
        skippedProductIds.push(sourceProd.id);
      } else if (options.onConflict === "update") {
        productsToUpdate.push({
          sourceProductId: sourceProd.id,
          targetProductId: existingProd.id,
          description: sourceProd.description,
          priceCents: sourceProd.priceCents,
          sourceImageUrl: sourceProd.imageUrl,
          previousImageUrl: existingProd.imageUrl,
          variants: clonedVariants,
          sourceAddonGroupIds,
        });
        if (sourceProd.imageUrl) {
          photosToCopy.push({ ownerKey: `update:${existingProd.id}`, sourceImageUrl: sourceProd.imageUrl });
        }
      } else {
        const dupName = nextDuplicateProductName(sourceProd.name, state.takenNames);
        state.takenNames.add(normalizeMenuName(dupName));
        const key = `prod-${newProdSeq++}`;
        productsToCreate.push({
          key,
          sourceProductId: sourceProd.id,
          targetCategory: state.ref,
          name: dupName,
          description: sourceProd.description,
          priceCents: sourceProd.priceCents,
          available: sourceProd.available,
          sourceImageUrl: sourceProd.imageUrl,
          variants: clonedVariants,
          sourceAddonGroupIds,
          position: state.nextProductPos++,
        });
        if (sourceProd.imageUrl) {
          photosToCopy.push({ ownerKey: `create:${key}`, sourceImageUrl: sourceProd.imageUrl });
        }
      }
    }
  }

  return {
    categoriesToCreate,
    productsToCreate,
    productsToUpdate,
    skippedProductIds,
    photosToCopy,
    featuredCategory,
    counts: {
      categoriesCreated: categoriesToCreate.length,
      productsCreated: productsToCreate.length,
      productsUpdated: productsToUpdate.length,
      productsSkipped: skippedProductIds.length,
    },
  };
}

export const MENU_TRANSFER_MESSAGES = {
  fromRequired: "Elegí el local de origen",
  targetsRequired: "Elegí al menos un local de destino",
  categoriesRequired: "Elegí al menos una categoría",
  targetRequired: "Elegí un local de destino",
} as const;

const uniqueNonEmptyIds = (requiredMessage: string) =>
  z
    .array(z.string().min(1))
    .min(1, requiredMessage)
    .transform((ids) => [...new Set(ids)]);

/** Body of `POST /api/menu/import`. */
export const menuImportSchema = z.object({
  fromRestaurantId: z.string().min(1, MENU_TRANSFER_MESSAGES.fromRequired),
  categoryIds: uniqueNonEmptyIds(MENU_TRANSFER_MESSAGES.categoriesRequired),
  onConflict: z.enum(["skip", "update"]),
});

export type MenuImportInput = z.infer<typeof menuImportSchema>;

/** Body of `POST /api/menu/export`. */
export const menuExportSchema = z.object({
  toRestaurantIds: uniqueNonEmptyIds(MENU_TRANSFER_MESSAGES.targetsRequired),
  categoryIds: uniqueNonEmptyIds(MENU_TRANSFER_MESSAGES.categoriesRequired),
  onConflict: z.enum(["skip", "update"]),
});

export type MenuExportInput = z.infer<typeof menuExportSchema>;

/** Body of `POST /api/products/:id/copy-to`. */
export const productCopySchema = z.object({
  restaurantId: z.string().min(1, MENU_TRANSFER_MESSAGES.targetRequired),
  onConflict: z.enum(["update", "duplicate"]).default("update"),
});

export type ProductCopyInput = z.infer<typeof productCopySchema>;

/** Query of `GET /api/menu/transfer-targets?productId=`. */
export const transferTargetsQuerySchema = z.object({
  productId: z.preprocess((value) => (value === "" ? undefined : value), z.string().min(1).optional()),
});

export type TransferTargetStatus = "ok" | "exists" | "missingCategory" | "paused";

export interface TransferTargetCategory {
  id: string;
  name: string;
  productCount: number;
}

export interface TransferTarget {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  status: TransferTargetStatus;
  /** Category summary of the locale (populated when `productId` is omitted). */
  categories: TransferTargetCategory[];
  productCount: number;
  /** Source category name that will be created when `status === "missingCategory"`. */
  missingCategoryName?: string;
  /** Next duplicate name (e.g. `"Clásica (2)"`) when `status === "exists"`. */
  duplicateName?: string;
}

export interface TransferTargetsResponse {
  targets: TransferTarget[];
}

export interface MenuExportTargetResult extends MenuCopyCounts {
  restaurantId: string;
  name: string;
}

export interface MenuExportResponse {
  results: MenuExportTargetResult[];
}

export interface ProductCopyResponse {
  restaurantId: string;
  restaurantName: string;
  action: "created" | "updated";
  productName: string;
  categoryCreated: boolean;
}
