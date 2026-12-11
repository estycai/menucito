import { and, asc, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Ingredient, MenuCopyCategory, MenuCopyProduct } from "@menucito/shared";
import {
  categories,
  customerTags,
  deliveryZones,
  ingredients,
  orderMessageTemplates,
  products,
  restaurantAppearance,
  restaurantHours,
  restaurantPaymentMethods,
  restaurantSettings,
  restaurants,
  type AppearanceRow,
  type CustomerTagRow,
  type DeliveryZoneRow,
  type IngredientRow,
  type NewCategoryRow,
  type NewCustomerTagRow,
  type NewDeliveryZoneRow,
  type NewIngredientRow,
  type NewPaymentMethodRow,
  type NewProductRow,
  type OrderMessageTemplateRow,
  type PaymentMethodRow,
  type StoreSettingsRow,
} from "../db/schema";

export interface ResolvedProductUpdate {
  id: string;
  description: string;
  priceCents: number;
  imageUrl: string | null;
}

export interface ResolvedMenuCopyBatch {
  categoriesToInsert: NewCategoryRow[];
  /** When set, unmarks any existing featured category in the target and marks this category id featured. */
  featuredCategoryId: string | null;
  productsToInsert: NewProductRow[];
  productsToUpdate: ResolvedProductUpdate[];
  ingredientsToReplaceProductIds: string[];
  ingredientsToInsert: NewIngredientRow[];
}

export type HoursDbRow = typeof restaurantHours.$inferSelect;
export type NewHoursDbRow = typeof restaurantHours.$inferInsert;

export interface InitialCopySourceData {
  delivery: boolean;
  takeaway: boolean;
  appearance: AppearanceRow | null;
  settings: StoreSettingsRow | null;
  paymentMethods: PaymentMethodRow[];
  hours: HoursDbRow[];
  orderMessages: OrderMessageTemplateRow[];
  deliveryZones: DeliveryZoneRow[];
  customerTags: CustomerTagRow[];
}

export interface InitialLocaleCopyBatch {
  deliveryAndTakeaway?: { delivery: boolean; takeaway: boolean };
  appearance?: {
    logoUrl: string | null;
    coverUrl: string | null;
    description: string;
    bgColor: string | null;
    primaryColor: string | null;
  };
  settingsPatch?: Partial<
    Pick<
      StoreSettingsRow,
      "acceptingOrders" | "acceptOrdersOutsideHours" | "minOrderCents" | "shippingCents" | "deliveryMode"
    >
  >;
  paymentMethods?: NewPaymentMethodRow[];
  hours?: NewHoursDbRow[];
  orderMessages?: OrderMessageTemplateRow[];
  deliveryZones?: NewDeliveryZoneRow[];
  customerTags?: NewCustomerTagRow[];
  menu?: ResolvedMenuCopyBatch;
}

export interface LocaleCopyRepository {
  readMenuSnapshot(restaurantId: string): Promise<MenuCopyCategory[]>;
  applyMenuCopyBatch(targetRestaurantId: string, batch: ResolvedMenuCopyBatch, now: Date): Promise<void>;
  readInitialCopySource(sourceRestaurantId: string): Promise<InitialCopySourceData | null>;
  applyInitialLocaleCopyBatch(targetRestaurantId: string, data: InitialLocaleCopyBatch, now: Date): Promise<void>;
  deleteRestaurant(restaurantId: string): Promise<void>;
}

function toIngredient(row: IngredientRow): Ingredient {
  return {
    name: row.name,
    includedQty: row.includedQty,
    minQty: row.minQty,
    maxQty: row.maxQty,
    extraPriceCents: row.extraPriceCents,
  };
}

export function createLocaleCopyRepository(d1: D1Database): LocaleCopyRepository {
  const db = drizzle(d1);
  type BatchStatement = Parameters<typeof db.batch>[0][number];

  function menuBatchStatements(targetRestaurantId: string, batch: ResolvedMenuCopyBatch, now: Date): BatchStatement[] {
    const statements: BatchStatement[] = [];

    if (batch.featuredCategoryId !== null) {
      statements.push(
        db
          .update(categories)
          .set({ isFeatured: false, updatedAt: now })
          .where(and(eq(categories.restaurantId, targetRestaurantId), eq(categories.isFeatured, true))),
      );
    }

    for (const cat of batch.categoriesToInsert) {
      statements.push(db.insert(categories).values(cat));
    }

    if (
      batch.featuredCategoryId !== null &&
      !batch.categoriesToInsert.some((cat) => cat.id === batch.featuredCategoryId)
    ) {
      statements.push(
        db
          .update(categories)
          .set({ isFeatured: true, updatedAt: now })
          .where(and(eq(categories.restaurantId, targetRestaurantId), eq(categories.id, batch.featuredCategoryId))),
      );
    }

    for (const prod of batch.productsToInsert) {
      statements.push(db.insert(products).values(prod));
    }

    for (const upd of batch.productsToUpdate) {
      statements.push(
        db
          .update(products)
          .set({
            description: upd.description,
            priceCents: upd.priceCents,
            imageUrl: upd.imageUrl,
            updatedAt: now,
          })
          .where(and(eq(products.restaurantId, targetRestaurantId), eq(products.id, upd.id))),
      );
    }

    const DELETE_CHUNK = 80;
    for (let start = 0; start < batch.ingredientsToReplaceProductIds.length; start += DELETE_CHUNK) {
      const chunk = batch.ingredientsToReplaceProductIds.slice(start, start + DELETE_CHUNK);
      statements.push(db.delete(ingredients).where(inArray(ingredients.productId, chunk)));
    }

    for (const ing of batch.ingredientsToInsert) {
      statements.push(db.insert(ingredients).values(ing));
    }

    return statements;
  }

  return {
    async readMenuSnapshot(restaurantId) {
      const [catRows, prodRows, ingRows] = await Promise.all([
        db
          .select()
          .from(categories)
          .where(eq(categories.restaurantId, restaurantId))
          .orderBy(asc(categories.position), asc(categories.createdAt))
          .all(),
        db
          .select()
          .from(products)
          .where(eq(products.restaurantId, restaurantId))
          .orderBy(asc(products.position), asc(products.createdAt))
          .all(),
        db
          .select({ ingredient: ingredients })
          .from(ingredients)
          .innerJoin(products, eq(ingredients.productId, products.id))
          .where(eq(products.restaurantId, restaurantId))
          .orderBy(asc(ingredients.productId), asc(ingredients.position))
          .all(),
      ]);

      const ingByProduct = new Map<string, Ingredient[]>();
      for (const { ingredient } of ingRows) {
        const list = ingByProduct.get(ingredient.productId) ?? [];
        list.push(toIngredient(ingredient));
        ingByProduct.set(ingredient.productId, list);
      }

      const prodByCategory = new Map<string, MenuCopyProduct[]>(catRows.map((c) => [c.id, []]));
      for (const prod of prodRows) {
        prodByCategory.get(prod.categoryId)?.push({
          id: prod.id,
          name: prod.name,
          description: prod.description,
          priceCents: prod.priceCents,
          imageUrl: prod.imageUrl,
          available: prod.available,
          ingredients: ingByProduct.get(prod.id) ?? [],
          position: prod.position,
        });
      }

      return catRows.map((cat) => ({
        id: cat.id,
        name: cat.name,
        featured: cat.isFeatured,
        position: cat.position,
        products: prodByCategory.get(cat.id) ?? [],
      }));
    },

    async applyMenuCopyBatch(targetRestaurantId, batch, now) {
      const statements = menuBatchStatements(targetRestaurantId, batch, now);
      if (statements.length === 0) return;
      await db.batch(statements as [BatchStatement, ...BatchStatement[]]);
    },

    async readInitialCopySource(sourceRestaurantId) {
      const [rest, appearance, settings, paymentMethods, hours, orderMessages, zones, tags] = await Promise.all([
        db
          .select({ delivery: restaurants.delivery, takeaway: restaurants.takeaway })
          .from(restaurants)
          .where(eq(restaurants.id, sourceRestaurantId))
          .get(),
        db
          .select()
          .from(restaurantAppearance)
          .where(eq(restaurantAppearance.restaurantId, sourceRestaurantId))
          .get(),
        db
          .select()
          .from(restaurantSettings)
          .where(eq(restaurantSettings.restaurantId, sourceRestaurantId))
          .get(),
        db
          .select()
          .from(restaurantPaymentMethods)
          .where(eq(restaurantPaymentMethods.restaurantId, sourceRestaurantId))
          .all(),
        db
          .select()
          .from(restaurantHours)
          .where(eq(restaurantHours.restaurantId, sourceRestaurantId))
          .orderBy(asc(restaurantHours.weekday), asc(restaurantHours.sort))
          .all(),
        db
          .select()
          .from(orderMessageTemplates)
          .where(eq(orderMessageTemplates.restaurantId, sourceRestaurantId))
          .all(),
        db
          .select()
          .from(deliveryZones)
          .where(eq(deliveryZones.restaurantId, sourceRestaurantId))
          .orderBy(asc(deliveryZones.sort))
          .all(),
        db
          .select()
          .from(customerTags)
          .where(eq(customerTags.restaurantId, sourceRestaurantId))
          .all(),
      ]);

      if (!rest) return null;
      return {
        delivery: rest.delivery,
        takeaway: rest.takeaway,
        appearance: appearance ?? null,
        settings: settings ?? null,
        paymentMethods,
        hours,
        orderMessages,
        deliveryZones: zones,
        customerTags: tags,
      };
    },

    async applyInitialLocaleCopyBatch(targetRestaurantId, data, now) {
      const statements: BatchStatement[] = [];

      if (data.deliveryAndTakeaway) {
        statements.push(
          db
            .update(restaurants)
            .set({ ...data.deliveryAndTakeaway, updatedAt: now })
            .where(eq(restaurants.id, targetRestaurantId)),
        );
      }

      if (data.appearance) {
        statements.push(
          db
            .update(restaurantAppearance)
            .set({ ...data.appearance, updatedAt: now })
            .where(eq(restaurantAppearance.restaurantId, targetRestaurantId)),
        );
      }

      if (data.settingsPatch && Object.keys(data.settingsPatch).length > 0) {
        statements.push(
          db
            .update(restaurantSettings)
            .set({ ...data.settingsPatch, updatedAt: now })
            .where(eq(restaurantSettings.restaurantId, targetRestaurantId)),
        );
      }

      if (data.paymentMethods) {
        statements.push(
          db.delete(restaurantPaymentMethods).where(eq(restaurantPaymentMethods.restaurantId, targetRestaurantId)),
        );
        for (const pm of data.paymentMethods) {
          statements.push(db.insert(restaurantPaymentMethods).values(pm));
        }
      }

      if (data.hours) {
        statements.push(db.delete(restaurantHours).where(eq(restaurantHours.restaurantId, targetRestaurantId)));
        for (const slot of data.hours) {
          statements.push(db.insert(restaurantHours).values(slot));
        }
      }

      if (data.orderMessages) {
        statements.push(
          db.delete(orderMessageTemplates).where(eq(orderMessageTemplates.restaurantId, targetRestaurantId)),
        );
        for (const msg of data.orderMessages) {
          statements.push(db.insert(orderMessageTemplates).values(msg));
        }
      }

      if (data.deliveryZones) {
        statements.push(db.delete(deliveryZones).where(eq(deliveryZones.restaurantId, targetRestaurantId)));
        for (const zone of data.deliveryZones) {
          statements.push(db.insert(deliveryZones).values(zone));
        }
      }

      if (data.customerTags) {
        statements.push(db.delete(customerTags).where(eq(customerTags.restaurantId, targetRestaurantId)));
        for (const tag of data.customerTags) {
          statements.push(db.insert(customerTags).values(tag));
        }
      }

      if (data.menu) {
        statements.push(...menuBatchStatements(targetRestaurantId, data.menu, now));
      }

      if (statements.length === 0) return;
      await db.batch(statements as [BatchStatement, ...BatchStatement[]]);
    },

    async deleteRestaurant(restaurantId) {
      await db.delete(restaurants).where(eq(restaurants.id, restaurantId)).run();
    },
  };
}
