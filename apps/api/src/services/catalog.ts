import {
  MEDIA_CONTENT_TYPE,
  PRODUCT_PHOTO_MAX_BYTES,
  cheapestVisibleVariantPriceCents,
  planLimitsFor,
  type Catalog,
  type Category,
  type CreateProductInput,
  type PlanLimits,
  type Product,
  type ProductPhotoUploadResult,
  type ProductVariant,
  type ProductVariantInput,
  type UpdateProductInput,
} from "@menucito/shared";
import type { CategoryRow, ProductRow, ProductVariantRow } from "../db/schema";
import { createAddonGroupsRepository, type AddonGroupsRepository } from "../repositories/addon-groups";
import { CATEGORY_NAME_UNIQUE_INDEX, createCategoriesRepository, type CategoriesRepository } from "../repositories/categories";
import { ForeignKeyViolationError, UniqueViolationError } from "../repositories/errors";
import { createProductsRepository, type ProductChanges, type ProductsRepository } from "../repositories/products";
import { createRestaurantsRepository, type RestaurantsRepository } from "../repositories/restaurants";
import { createVariantsRepository, type VariantsRepository } from "../repositories/variants";
import { createMediaStorage, publicPathFor, type MediaStorage } from "../storage/media";
import { AddonGroupNotFoundError, DomainError, PlanFeatureError, PlanLimitError, RestaurantNotFoundError, ValidationError } from "./errors";
import { assertWebpUpload, deleteMediaQuietly, type ImageUpload } from "./uploads";

// Moved to `errors.ts`; re-exported so existing imports keep working.
export { PlanFeatureError, PlanLimitError };

export class CategoryNotFoundError extends DomainError {
  readonly code = "CATEGORY_NOT_FOUND";
  constructor() {
    super("Category not found");
  }
}

export class ProductNotFoundError extends DomainError {
  readonly code = "PRODUCT_NOT_FOUND";
  constructor() {
    super("Product not found");
  }
}

export class CategoryNameTakenError extends DomainError {
  readonly code = "CATEGORY_NAME_TAKEN";
  constructor() {
    super("You already have a category with that name");
  }
}

export class CategoryNotEmptyError extends DomainError {
  readonly code = "CATEGORY_NOT_EMPTY";
  constructor() {
    super("Move or delete the products of this category first");
  }
}

function toCategory(row: CategoryRow): Category {
  return { id: row.id, name: row.name, position: row.position, featured: row.isFeatured };
}

function toVariant(row: ProductVariantRow): ProductVariant {
  return {
    id: row.id,
    name: row.name,
    priceCents: row.priceCents,
    costCents: row.costCents,
    visible: row.visible,
    available: row.available,
    position: row.position,
  };
}

function toProduct(
  row: ProductRow,
  variants: readonly ProductVariantRow[] = [],
  addonGroupIds: readonly string[] = [],
): Product {
  return {
    id: row.id,
    categoryId: row.categoryId,
    name: row.name,
    description: row.description,
    priceCents: row.priceCents,
    imageUrl: row.imageUrl,
    available: row.available,
    variants: variants.map(toVariant),
    addonGroupIds: [...addonGroupIds],
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function buildVariantRows(productId: string, list: readonly ProductVariantInput[], existingIds: ReadonlySet<string>) {
  const used = new Set<string>();
  return list.map((variant, position) => {
    const keepId = variant.id && existingIds.has(variant.id) && !used.has(variant.id) ? variant.id : crypto.randomUUID();
    used.add(keepId);
    return {
      id: keepId,
      productId,
      name: variant.name,
      priceCents: variant.priceCents,
      costCents: variant.costCents ?? null,
      visible: variant.visible,
      available: variant.available,
      position,
    };
  });
}

const nextPosition = (max: number | null) => (max ?? -1) + 1;

/** The category was deleted between the check and the write. */
function translateMissingCategory(error: unknown): never {
  throw error instanceof ForeignKeyViolationError ? new CategoryNotFoundError() : error;
}

/** `ids` must be exactly the current set (same ids, each once); otherwise nothing is reordered. */
function assertSameSet(ids: readonly string[], current: readonly { id: string }[]) {
  const known = new Set(current.map((row) => row.id));
  if (ids.length !== known.size || new Set(ids).size !== ids.length || !ids.every((id) => known.has(id))) {
    throw new ValidationError("ids: must list every current id exactly once");
  }
}

export interface CatalogDependencies {
  restaurants: RestaurantsRepository;
  categories: CategoriesRepository;
  products: ProductsRepository;
  variants: VariantsRepository;
  addonGroups?: AddonGroupsRepository;
  storage: MediaStorage;
  /** Plan limits lookup; injectable so tests can simulate other plans. */
  limitsFor?: (plan: string) => PlanLimits;
}

/**
 * Menu catalog of the owner's restaurant: categories, products, plan limits and product photos.
 * The tenant is always the member's restaurant, `restaurantId` (from the session, resolved by `requireMember`); every repository call
 * is scoped by its id, so a foreign or unknown id is a 404, never a 403.
 */
export function createCatalogService({
  restaurants,
  categories,
  products,
  variants,
  addonGroups,
  storage,
  limitsFor = planLimitsFor,
}: CatalogDependencies) {
  const deleteQuietly = (imageUrl: string | null) => deleteMediaQuietly(storage, imageUrl, "catalog");

  async function restaurantOf(restaurantId: string) {
    const restaurant = await restaurants.findById(restaurantId);
    if (!restaurant) throw new RestaurantNotFoundError();
    return restaurant;
  }

  async function categoryOf(restaurantId: string, id: string) {
    const category = await categories.find(restaurantId, id);
    if (!category) throw new CategoryNotFoundError();
    return category;
  }

  async function productOf(restaurantId: string, id: string) {
    const product = await products.find(restaurantId, id);
    if (!product) throw new ProductNotFoundError();
    return product;
  }

  function translateNameTaken(error: unknown): never {
    if (error instanceof UniqueViolationError && error.column === CATEGORY_NAME_UNIQUE_INDEX) {
      throw new CategoryNameTakenError();
    }
    throw error;
  }

  return {
    /**
     * Every category with its products (both ordered by position), each with its ingredients
     * (one extra query for the whole restaurant), and the plan usage.
     */
    async getCatalog(restaurantId: string): Promise<Catalog> {
      const restaurant = await restaurantOf(restaurantId);
      const [categoryRows, productRows, variantRows, groupRows, assignmentRows] = await Promise.all([
        categories.list(restaurant.id),
        products.list(restaurant.id),
        variants.listByRestaurant(restaurant.id),
        addonGroups ? addonGroups.listGroups(restaurant.id) : Promise.resolve([]),
        addonGroups ? addonGroups.listAssignmentsByRestaurant(restaurant.id) : Promise.resolve([]),
      ]);
      const variantsByProduct = new Map<string, ProductVariantRow[]>();
      for (const row of variantRows) {
        const list = variantsByProduct.get(row.productId) ?? [];
        list.push(row);
        variantsByProduct.set(row.productId, list);
      }
      const groupOrder = new Map(groupRows.map((g, idx) => [g.id, idx]));
      const groupsByProduct = new Map<string, string[]>();
      for (const link of assignmentRows) {
        const list = groupsByProduct.get(link.productId) ?? [];
        list.push(link.groupId);
        groupsByProduct.set(link.productId, list);
      }
      for (const list of groupsByProduct.values()) {
        list.sort((a, b) => (groupOrder.get(a) ?? 0) - (groupOrder.get(b) ?? 0));
      }
      const byCategory = new Map<string, Product[]>(categoryRows.map((row) => [row.id, []]));
      for (const row of productRows) {
        byCategory.get(row.categoryId)?.push(toProduct(row, variantsByProduct.get(row.id), groupsByProduct.get(row.id)));
      }

      const limits = limitsFor(restaurant.plan);
      return {
        categories: categoryRows.map((row) => ({ ...toCategory(row), products: byCategory.get(row.id) ?? [] })),
        usage: { products: productRows.length, maxProducts: limits.maxProducts, productPhotos: limits.productPhotos },
      };
    },

    /** Creates a category at the end of the list. `name` must already be validated (trimmed). */
    async createCategory(restaurantId: string, name: string): Promise<Category> {
      const restaurant = await restaurantOf(restaurantId);
      const now = new Date();
      const row = await categories
        .insert({
          id: crypto.randomUUID(),
          restaurantId: restaurant.id,
          name,
          position: nextPosition(await categories.maxPosition(restaurant.id)),
          createdAt: now,
          updatedAt: now,
        })
        .catch(translateNameTaken);
      return toCategory(row);
    },

    async renameCategory(restaurantId: string, id: string, name: string): Promise<Category> {
      const restaurant = await restaurantOf(restaurantId);
      const row = await categories.rename(restaurant.id, id, name, new Date()).catch(translateNameTaken);
      if (!row) throw new CategoryNotFoundError();
      return toCategory(row);
    },

    /**
     * Deletes an empty category. A category with products is never deleted (409): cascading would
     * silently destroy many products and their photos with one click.
     */
    async deleteCategory(restaurantId: string, id: string): Promise<void> {
      const restaurant = await restaurantOf(restaurantId);
      await categoryOf(restaurant.id, id);
      if ((await products.countByCategory(restaurant.id, id)) > 0) throw new CategoryNotEmptyError();
      try {
        // `on delete restrict` also covers a product created between the count and the delete.
        if (!(await categories.delete(restaurant.id, id))) throw new CategoryNotFoundError();
      } catch (error) {
        if (error instanceof ForeignKeyViolationError) throw new CategoryNotEmptyError();
        throw error;
      }
    },

    /**
     * Marks the category as the featured one (the previous one stops being featured, atomically) or,
     * with `featured: false`, unmarks it. Unmarking a category that is not the featured one changes
     * nothing. Not a plan feature.
     */
    async setCategoryFeatured(restaurantId: string, id: string, featured: boolean): Promise<void> {
      const restaurant = await restaurantOf(restaurantId);
      await categoryOf(restaurant.id, id);
      if (featured) await categories.setFeatured(restaurant.id, id, new Date());
      else await categories.clearFeatured(restaurant.id, id, new Date());
    },

    /** Rewrites the category order. `ids` must be exactly the restaurant's categories. */
    async reorderCategories(restaurantId: string, ids: readonly string[]): Promise<void> {
      const restaurant = await restaurantOf(restaurantId);
      assertSameSet(ids, await categories.list(restaurant.id));
      await categories.reorder(restaurant.id, ids, new Date());
    },

    /** Rewrites the product order of a category. `ids` must be exactly its products. */
    async reorderProducts(restaurantId: string, categoryId: string, ids: readonly string[]): Promise<void> {
      const restaurant = await restaurantOf(restaurantId);
      await categoryOf(restaurant.id, categoryId);
      assertSameSet(ids, await products.listByCategory(restaurant.id, categoryId));
      await products.reorder(restaurant.id, categoryId, ids, new Date());
    },

    async getProduct(restaurantId: string, id: string): Promise<Product> {
      const restaurant = await restaurantOf(restaurantId);
      const product = await productOf(restaurant.id, id);
      const [variantRows, groupRows, links] = await Promise.all([
        variants.listByProduct(product.id),
        addonGroups ? addonGroups.listGroups(restaurant.id) : Promise.resolve([]),
        addonGroups ? addonGroups.listAssignmentsByProduct(product.id) : Promise.resolve([]),
      ]);
      const groupOrder = new Map(groupRows.map((g, idx) => [g.id, idx]));
      const groupIds = links.map((l) => l.groupId).sort((a, b) => (groupOrder.get(a) ?? 0) - (groupOrder.get(b) ?? 0));
      return toProduct(product, variantRows, groupIds);
    },

    /**
     * Creates a product at the end of its category. Only creation is limited by the plan: a
     * restaurant above the limit (e.g. after a downgrade) keeps, edits and deletes its products.
     * Known gap: the limit is checked with a count before the insert, so two concurrent creates
     * can exceed it by one. Acceptable for a soft commercial limit.
     */
    async createProduct(restaurantId: string, input: CreateProductInput): Promise<Product> {
      const restaurant = await restaurantOf(restaurantId);
      await categoryOf(restaurant.id, input.categoryId);

      const limits = limitsFor(restaurant.plan);
      if (limits.maxProducts !== null && (await products.count(restaurant.id)) >= limits.maxProducts) {
        throw new PlanLimitError(`Your plan allows up to ${limits.maxProducts} products`);
      }
      if ((input.variants.length > 0 || input.addonGroupIds.length > 0) && !limits.variantsAndAddons) {
        throw new PlanFeatureError("Product variants and addons are not included in your plan");
      }
      if (input.addonGroupIds.length > 0 && addonGroups) {
        const owned = new Set((await addonGroups.listGroups(restaurant.id)).map((g) => g.id));
        if (input.addonGroupIds.some((gid) => !owned.has(gid))) throw new AddonGroupNotFoundError();
      }

      const effectivePriceCents = cheapestVisibleVariantPriceCents(input.variants) ?? input.priceCents;
      const now = new Date();
      const row = await products.insert({
        id: crypto.randomUUID(),
        restaurantId: restaurant.id,
        categoryId: input.categoryId,
        name: input.name,
        description: input.description,
        priceCents: effectivePriceCents,
        available: input.available,
        position: nextPosition(await products.maxPosition(restaurant.id, input.categoryId)),
        createdAt: now,
        updatedAt: now,
      }).catch(translateMissingCategory);

      if (input.variants.length > 0) {
        await variants.replace(row.id, buildVariantRows(row.id, input.variants, new Set()));
      }
      if (input.addonGroupIds.length > 0 && addonGroups) {
        await addonGroups.replaceProductAssignments(row.id, input.addonGroupIds);
      }
      return toProduct(
        row,
        input.variants.length > 0 ? await variants.listByProduct(row.id) : [],
        input.addonGroupIds,
      );
    },

    /** Partial update. Changing the category moves the product to the end of the new one. */
    async updateProduct(restaurantId: string, id: string, input: UpdateProductInput): Promise<Product> {
      const restaurant = await restaurantOf(restaurantId);
      const current = await productOf(restaurant.id, id);

      if ((input.variants !== undefined || input.addonGroupIds !== undefined) && !limitsFor(restaurant.plan).variantsAndAddons) {
        throw new PlanFeatureError("Product variants and addons are not included in your plan");
      }
      if (input.addonGroupIds !== undefined && addonGroups) {
        const owned = new Set((await addonGroups.listGroups(restaurant.id)).map((g) => g.id));
        if (input.addonGroupIds.some((gid) => !owned.has(gid))) throw new AddonGroupNotFoundError();
      }

      const changes: ProductChanges = {};
      if (input.categoryId !== undefined) changes.categoryId = input.categoryId;
      if (input.name !== undefined) changes.name = input.name;
      if (input.description !== undefined) changes.description = input.description;
      if (input.priceCents !== undefined) changes.priceCents = input.priceCents;
      if (input.available !== undefined) changes.available = input.available;

      if (input.categoryId !== undefined && input.categoryId !== current.categoryId) {
        await categoryOf(restaurant.id, input.categoryId);
        changes.position = nextPosition(await products.maxPosition(restaurant.id, input.categoryId));
      }

      if (input.variants !== undefined) {
        const existing = await variants.listByProduct(id);
        const existingIds = new Set(existing.map((v) => v.id));
        await variants
          .replace(id, buildVariantRows(id, input.variants, existingIds))
          .catch((error: unknown) => {
            throw error instanceof ForeignKeyViolationError ? new ProductNotFoundError() : error;
          });
        if (input.variants.length > 0) {
          changes.priceCents = cheapestVisibleVariantPriceCents(input.variants) ?? current.priceCents;
        }
      }
      if (input.addonGroupIds !== undefined && addonGroups) {
        await addonGroups.replaceProductAssignments(id, input.addonGroupIds);
      }

      const row = await products.update(restaurant.id, id, changes, new Date()).catch(translateMissingCategory);
      if (!row) throw new ProductNotFoundError();
      const [variantRows, groupRows, links] = await Promise.all([
        variants.listByProduct(row.id),
        addonGroups ? addonGroups.listGroups(restaurant.id) : Promise.resolve([]),
        addonGroups ? addonGroups.listAssignmentsByProduct(row.id) : Promise.resolve([]),
      ]);
      const groupOrder = new Map(groupRows.map((g, idx) => [g.id, idx]));
      const groupIds = links.map((l) => l.groupId).sort((a, b) => (groupOrder.get(a) ?? 0) - (groupOrder.get(b) ?? 0));
      return toProduct(row, variantRows, groupIds);
    },

    /** Deletes the product (its ingredients go with it), then its photo (best effort). */
    async deleteProduct(restaurantId: string, id: string): Promise<void> {
      const restaurant = await restaurantOf(restaurantId);
      const deleted = await products.delete(restaurant.id, id);
      if (!deleted) throw new ProductNotFoundError();
      await deleteQuietly(deleted.imageUrl);
    },

    /**
     * Stores a new product photo and replaces the previous one. Same order as the logo: write the
     * new object, point the product at it, then delete the old object (logged, not raised).
     */
    async uploadProductPhoto(restaurantId: string, id: string, upload: ImageUpload): Promise<ProductPhotoUploadResult> {
      assertWebpUpload(upload, "photo", PRODUCT_PHOTO_MAX_BYTES);
      const restaurant = await restaurantOf(restaurantId);
      const product = await productOf(restaurant.id, id);
      if (!limitsFor(restaurant.plan).productPhotos) {
        throw new PlanLimitError("Product photos are not included in your plan");
      }

      // Random name per upload, so cached copies of an older photo never go stale.
      const key = `products/${restaurant.id}/${crypto.randomUUID()}.webp`;
      const imageUrl = publicPathFor(key);
      await storage.put(key, upload.bytes, MEDIA_CONTENT_TYPE);

      let updated: ProductRow | null;
      try {
        updated = await products.updateImageUrl(restaurant.id, id, imageUrl, new Date());
      } catch (error) {
        await deleteQuietly(imageUrl);
        throw error;
      }
      if (!updated) {
        // Deleted while uploading.
        await deleteQuietly(imageUrl);
        throw new ProductNotFoundError();
      }

      await deleteQuietly(product.imageUrl);
      return { imageUrl };
    },

    /** Removes the photo (no-op when there is none; allowed on every plan). */
    async removeProductPhoto(restaurantId: string, id: string): Promise<void> {
      const restaurant = await restaurantOf(restaurantId);
      const product = await productOf(restaurant.id, id);
      if (!product.imageUrl) return;
      await products.updateImageUrl(restaurant.id, id, null, new Date());
      await deleteQuietly(product.imageUrl);
    },
  };
}

export type CatalogService = ReturnType<typeof createCatalogService>;

/** Wires the service with D1 and the R2 media bucket. */
export function catalogServiceFor(db: D1Database, bucket: R2Bucket): CatalogService {
  return createCatalogService({
    restaurants: createRestaurantsRepository(db),
    categories: createCategoriesRepository(db),
    products: createProductsRepository(db),
    variants: createVariantsRepository(db),
    addonGroups: createAddonGroupsRepository(db),
    storage: createMediaStorage(bucket),
  });
}
