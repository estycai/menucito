import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { MenuCopyCategory, MenuCopyProduct, MenuCopyVariant } from "@menucito/shared";
import {
  addonGroups,
  addons,
  categories,
  customerTags,
  deliveryZones,
  orderMessageTemplates,
  productAddonGroups,
  productVariants,
  products,
  restaurantAppearance,
  restaurantHours,
  restaurantPaymentMethods,
  restaurantSettings,
  restaurants,
  type AddonGroupRow,
  type AddonRow,
  type AppearanceRow,
  type CustomerTagRow,
  type DeliveryZoneRow,
  type NewAddonGroupRow,
  type NewAddonRow,
  type NewCategoryRow,
  type NewCustomerTagRow,
  type NewDeliveryZoneRow,
  type NewPaymentMethodRow,
  type NewProductRow,
  type NewProductVariantRow,
  type OrderMessageTemplateRow,
  type PaymentMethodRow,
  type ProductVariantRow,
  type StoreSettingsRow,
} from "../db/schema";

export interface ResolvedProductUpdate {
  id: string;
  description: string;
  priceCents: number;
  imageUrl: string | null;
}

export interface AddonGroupCopySnapshot {
  group: AddonGroupRow;
  addons: AddonRow[];
}

export interface ResolvedMenuCopyBatch {
  categoriesToInsert: NewCategoryRow[];
  /** When set, unmarks any existing featured category in the target and marks this category id featured. */
  featuredCategoryId: string | null;
  productsToInsert: NewProductRow[];
  productsToUpdate: ResolvedProductUpdate[];
  variantsToReplaceProductIds: string[];
  variantsToInsert: NewProductVariantRow[];
  addonGroupsToInsert?: NewAddonGroupRow[];
  addonsToInsert?: NewAddonRow[];
  productAddonGroupsToReplaceProductIds?: string[];
  productAddonGroupsToInsert?: { productId: string; groupId: string }[];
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
  readAddonGroupsSnapshot(restaurantId: string): Promise<AddonGroupCopySnapshot[]>;
  applyMenuCopyBatch(targetRestaurantId: string, batch: ResolvedMenuCopyBatch, now: Date): Promise<void>;
  readInitialCopySource(sourceRestaurantId: string): Promise<InitialCopySourceData | null>;
  applyInitialLocaleCopyBatch(targetRestaurantId: string, data: InitialLocaleCopyBatch, now: Date): Promise<void>;
  deleteRestaurant(restaurantId: string): Promise<void>;
}

function toCopyVariant(row: ProductVariantRow): MenuCopyVariant {
  return {
    name: row.name,
    priceCents: row.priceCents,
    costCents: row.costCents,
    visible: row.visible,
    available: row.available,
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
    for (let start = 0; start < batch.variantsToReplaceProductIds.length; start += DELETE_CHUNK) {
      const chunk = batch.variantsToReplaceProductIds.slice(start, start + DELETE_CHUNK);
      statements.push(db.delete(productVariants).where(inArray(productVariants.productId, chunk)));
    }

    for (const variant of batch.variantsToInsert) {
      statements.push(db.insert(productVariants).values(variant));
    }

    for (const group of batch.addonGroupsToInsert ?? []) {
      statements.push(db.insert(addonGroups).values(group));
    }

    for (const addon of batch.addonsToInsert ?? []) {
      statements.push(db.insert(addons).values(addon));
    }

    const replaceAddonProdIds = batch.productAddonGroupsToReplaceProductIds ?? [];
    for (let start = 0; start < replaceAddonProdIds.length; start += DELETE_CHUNK) {
      const chunk = replaceAddonProdIds.slice(start, start + DELETE_CHUNK);
      statements.push(db.delete(productAddonGroups).where(inArray(productAddonGroups.productId, chunk)));
    }

    for (const link of batch.productAddonGroupsToInsert ?? []) {
      statements.push(db.insert(productAddonGroups).values(link));
    }

    return statements;
  }

  return {
    async readMenuSnapshot(restaurantId) {
      const [catRows, prodRows, variantRows, addonLinkRows] = await Promise.all([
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
          .select({ variant: productVariants })
          .from(productVariants)
          .innerJoin(products, eq(productVariants.productId, products.id))
          .where(eq(products.restaurantId, restaurantId))
          .orderBy(asc(productVariants.productId), asc(productVariants.position))
          .all(),
        db
          .select({ link: productAddonGroups })
          .from(productAddonGroups)
          .innerJoin(products, eq(productAddonGroups.productId, products.id))
          .where(eq(products.restaurantId, restaurantId))
          .all(),
      ]);

      const variantsByProduct = new Map<string, MenuCopyVariant[]>();
      for (const { variant } of variantRows) {
        const list = variantsByProduct.get(variant.productId) ?? [];
        list.push(toCopyVariant(variant));
        variantsByProduct.set(variant.productId, list);
      }

      const addonGroupsByProduct = new Map<string, string[]>();
      for (const { link } of addonLinkRows) {
        const list = addonGroupsByProduct.get(link.productId) ?? [];
        list.push(link.groupId);
        addonGroupsByProduct.set(link.productId, list);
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
          variants: variantsByProduct.get(prod.id) ?? [],
          addonGroupIds: addonGroupsByProduct.get(prod.id) ?? [],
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

    async readAddonGroupsSnapshot(restaurantId) {
      const [groups, addonRows] = await Promise.all([
        db
          .select()
          .from(addonGroups)
          .where(eq(addonGroups.restaurantId, restaurantId))
          .orderBy(desc(addonGroups.required), asc(addonGroups.position), asc(addonGroups.createdAt))
          .all(),
        db
          .select({ addon: addons })
          .from(addons)
          .innerJoin(addonGroups, eq(addons.groupId, addonGroups.id))
          .where(eq(addonGroups.restaurantId, restaurantId))
          .orderBy(asc(addons.groupId), asc(addons.position))
          .all(),
      ]);
      const byGroup = new Map<string, AddonRow[]>();
      for (const { addon } of addonRows) {
        const list = byGroup.get(addon.groupId) ?? [];
        list.push(addon);
        byGroup.set(addon.groupId, list);
      }
      return groups.map((group) => ({ group, addons: byGroup.get(group.id) ?? [] }));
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
