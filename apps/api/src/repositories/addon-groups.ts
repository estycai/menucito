import { and, asc, desc, eq, max, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  addonGroups,
  addons,
  productAddonGroups,
  type AddonGroupRow,
  type AddonRow,
  type NewAddonGroupRow,
  type NewAddonRow,
  type ProductAddonGroupRow,
} from "../db/schema";
import { translatingForeignKeyViolations, translatingUniqueViolations } from "./errors";

export const ADDON_GROUP_TITLE_UNIQUE_INDEX = "addon_groups_restaurant_title_unique";

export interface AddonGroupUpdatePatch {
  title: string;
  required: boolean;
  minQty: number;
  maxQty: number;
  visible: boolean;
  position: number;
  updatedAt: Date;
}

export interface AddonGroupsRepository {
  listGroups(restaurantId: string): Promise<AddonGroupRow[]>;
  findGroup(restaurantId: string, id: string): Promise<AddonGroupRow | null>;
  countGroups(restaurantId: string): Promise<number>;
  maxPosition(restaurantId: string, required: boolean): Promise<number | null>;
  listAddonsByRestaurant(restaurantId: string): Promise<AddonRow[]>;
  listAddonsByGroup(groupId: string): Promise<AddonRow[]>;
  listAssignmentsByRestaurant(restaurantId: string): Promise<ProductAddonGroupRow[]>;
  listAssignmentsByGroup(groupId: string): Promise<ProductAddonGroupRow[]>;
  listAssignmentsByProduct(productId: string): Promise<ProductAddonGroupRow[]>;
  insertGroupWithChildren(
    group: NewAddonGroupRow,
    addonRows: readonly NewAddonRow[],
    productIds: readonly string[],
  ): Promise<void>;
  replaceGroupWithChildren(
    restaurantId: string,
    groupId: string,
    patch: AddonGroupUpdatePatch,
    addonRows: readonly NewAddonRow[],
    productIds: readonly string[],
  ): Promise<void>;
  setVisible(restaurantId: string, groupId: string, visible: boolean, updatedAt: Date): Promise<AddonGroupRow | null>;
  reorder(restaurantId: string, requiredIds: readonly string[], optionalIds: readonly string[], updatedAt: Date): Promise<void>;
  deleteGroup(restaurantId: string, groupId: string): Promise<boolean>;
  replaceProductAssignments(productId: string, groupIds: readonly string[]): Promise<void>;
}

export function createAddonGroupsRepository(d1: D1Database): AddonGroupsRepository {
  const db = drizzle(d1);
  type BatchStatement = Parameters<typeof db.batch>[0][number];

  return {
    async listGroups(restaurantId) {
      return db
        .select()
        .from(addonGroups)
        .where(eq(addonGroups.restaurantId, restaurantId))
        .orderBy(desc(addonGroups.required), asc(addonGroups.position), asc(addonGroups.createdAt))
        .all();
    },

    async findGroup(restaurantId, id) {
      return (
        (await db
          .select()
          .from(addonGroups)
          .where(and(eq(addonGroups.restaurantId, restaurantId), eq(addonGroups.id, id)))
          .get()) ?? null
      );
    },

    async countGroups(restaurantId) {
      const row = await db
        .select({ count: sql<number>`count(*)` })
        .from(addonGroups)
        .where(eq(addonGroups.restaurantId, restaurantId))
        .get();
      return row?.count ?? 0;
    },

    async maxPosition(restaurantId, required) {
      const row = await db
        .select({ max: max(addonGroups.position) })
        .from(addonGroups)
        .where(and(eq(addonGroups.restaurantId, restaurantId), eq(addonGroups.required, required)))
        .get();
      return row?.max ?? null;
    },

    async listAddonsByRestaurant(restaurantId) {
      const rows = await db
        .select({ addon: addons })
        .from(addons)
        .innerJoin(addonGroups, eq(addons.groupId, addonGroups.id))
        .where(eq(addonGroups.restaurantId, restaurantId))
        .orderBy(asc(addons.groupId), asc(addons.position))
        .all();
      return rows.map((r) => r.addon);
    },

    async listAddonsByGroup(groupId) {
      return db.select().from(addons).where(eq(addons.groupId, groupId)).orderBy(asc(addons.position)).all();
    },

    async listAssignmentsByRestaurant(restaurantId) {
      const rows = await db
        .select({ link: productAddonGroups })
        .from(productAddonGroups)
        .innerJoin(addonGroups, eq(productAddonGroups.groupId, addonGroups.id))
        .where(eq(addonGroups.restaurantId, restaurantId))
        .all();
      return rows.map((r) => r.link);
    },

    async listAssignmentsByGroup(groupId) {
      return db.select().from(productAddonGroups).where(eq(productAddonGroups.groupId, groupId)).all();
    },

    async listAssignmentsByProduct(productId) {
      return db.select().from(productAddonGroups).where(eq(productAddonGroups.productId, productId)).all();
    },

    async insertGroupWithChildren(group, addonRows, productIds) {
      const statements: BatchStatement[] = [
        db.insert(addonGroups).values(group),
        ...addonRows.map((row) => db.insert(addons).values(row)),
        ...productIds.map((productId) => db.insert(productAddonGroups).values({ productId, groupId: group.id })),
      ];
      await translatingUniqueViolations(() =>
        translatingForeignKeyViolations(() => db.batch(statements as [BatchStatement, ...BatchStatement[]])),
      );
    },

    async replaceGroupWithChildren(restaurantId, groupId, patch, addonRows, productIds) {
      const statements: BatchStatement[] = [
        db
          .update(addonGroups)
          .set(patch)
          .where(and(eq(addonGroups.restaurantId, restaurantId), eq(addonGroups.id, groupId))),
        db.delete(addons).where(eq(addons.groupId, groupId)),
        ...addonRows.map((row) => db.insert(addons).values(row)),
        db.delete(productAddonGroups).where(eq(productAddonGroups.groupId, groupId)),
        ...productIds.map((productId) => db.insert(productAddonGroups).values({ productId, groupId })),
      ];
      await translatingUniqueViolations(() =>
        translatingForeignKeyViolations(() => db.batch(statements as [BatchStatement, ...BatchStatement[]])),
      );
    },

    async setVisible(restaurantId, groupId, visible, updatedAt) {
      return (
        (await db
          .update(addonGroups)
          .set({ visible, updatedAt })
          .where(and(eq(addonGroups.restaurantId, restaurantId), eq(addonGroups.id, groupId)))
          .returning()
          .get()) ?? null
      );
    },

    async reorder(restaurantId, requiredIds, optionalIds, updatedAt) {
      const statements: BatchStatement[] = [
        ...requiredIds.map((id, position) =>
          db
            .update(addonGroups)
            .set({ position, updatedAt })
            .where(and(eq(addonGroups.restaurantId, restaurantId), eq(addonGroups.id, id))),
        ),
        ...optionalIds.map((id, position) =>
          db
            .update(addonGroups)
            .set({ position, updatedAt })
            .where(and(eq(addonGroups.restaurantId, restaurantId), eq(addonGroups.id, id))),
        ),
      ];
      if (statements.length === 0) return;
      await db.batch(statements as [BatchStatement, ...BatchStatement[]]);
    },

    async deleteGroup(restaurantId, groupId) {
      const deleted = await db
        .delete(addonGroups)
        .where(and(eq(addonGroups.restaurantId, restaurantId), eq(addonGroups.id, groupId)))
        .returning({ id: addonGroups.id })
        .get();
      return Boolean(deleted);
    },

    async replaceProductAssignments(productId, groupIds) {
      const statements: BatchStatement[] = [
        db.delete(productAddonGroups).where(eq(productAddonGroups.productId, productId)),
        ...groupIds.map((groupId) => db.insert(productAddonGroups).values({ productId, groupId })),
      ];
      await translatingForeignKeyViolations(() => db.batch(statements as [BatchStatement, ...BatchStatement[]]));
    },
  };
}
