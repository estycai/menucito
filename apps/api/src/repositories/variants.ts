import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { productVariants, products, type NewProductVariantRow, type ProductVariantRow } from "../db/schema";
import { translatingForeignKeyViolations } from "./errors";

/**
 * Variants of products. Scoped via `products` on bulk reads, and by `productId` after the service
 * verifies the product belongs to the restaurant.
 */
export interface VariantsRepository {
  /** Variants of every product of the restaurant in one query, ordered by product, then `position`. */
  listByRestaurant(restaurantId: string): Promise<ProductVariantRow[]>;
  /** Variants of one product, ordered by `position`. */
  listByProduct(productId: string): Promise<ProductVariantRow[]>;
  /**
   * Replaces the whole variant list of the product in one D1 batch, so a failure leaves the old list.
   * Throws `ForeignKeyViolationError` when the product no longer exists.
   */
  replace(productId: string, rows: readonly NewProductVariantRow[]): Promise<void>;
}

export function createVariantsRepository(d1: D1Database): VariantsRepository {
  const db = drizzle(d1);

  return {
    async listByRestaurant(restaurantId) {
      const rows = await db
        .select({ variant: productVariants })
        .from(productVariants)
        .innerJoin(products, eq(productVariants.productId, products.id))
        .where(eq(products.restaurantId, restaurantId))
        .orderBy(asc(productVariants.productId), asc(productVariants.position))
        .all();
      return rows.map((row) => row.variant);
    },

    async listByProduct(productId) {
      return db
        .select()
        .from(productVariants)
        .where(eq(productVariants.productId, productId))
        .orderBy(asc(productVariants.position))
        .all();
    },

    async replace(productId, rows) {
      // One statement per row: D1 allows at most 100 bound parameters per statement.
      await translatingForeignKeyViolations(() =>
        db.batch([
          db.delete(productVariants).where(eq(productVariants.productId, productId)),
          ...rows.map((row) => db.insert(productVariants).values(row)),
        ]),
      );
    },
  };
}
