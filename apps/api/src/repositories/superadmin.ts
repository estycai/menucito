import { asc, count, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  localePaused,
  ownerAccounts,
  products,
  restaurants,
  subscriptions,
  user,
  type OwnerAccountRow,
  type SubscriptionRow,
} from "../db/schema";

export interface RawAccountRow {
  account: OwnerAccountRow;
  ownerName: string;
  ownerEmail: string;
}

export interface RawLocaleRow {
  id: string;
  accountId: string;
  name: string;
  slug: string;
  paused: boolean;
  createdAt: Date;
}

export interface SuperadminRepository {
  listAllAccounts(): Promise<RawAccountRow[]>;
  findAccountById(accountId: string): Promise<RawAccountRow | null>;
  listAllLocales(): Promise<RawLocaleRow[]>;
  listLocalesByAccount(accountId: string): Promise<(RawLocaleRow & { productsCount: number })[]>;
  listAllSubscriptions(): Promise<SubscriptionRow[]>;
  findLatestSubscription(accountId: string): Promise<SubscriptionRow | null>;
}

export function createSuperadminRepository(d1: D1Database): SuperadminRepository {
  const db = drizzle(d1);

  return {
    async listAllAccounts() {
      return db
        .select({
          account: ownerAccounts,
          ownerName: user.name,
          ownerEmail: user.email,
        })
        .from(ownerAccounts)
        .innerJoin(user, eq(user.id, ownerAccounts.ownerUserId))
        .orderBy(desc(ownerAccounts.createdAt))
        .all();
    },

    async findAccountById(accountId) {
      return (
        (await db
          .select({
            account: ownerAccounts,
            ownerName: user.name,
            ownerEmail: user.email,
          })
          .from(ownerAccounts)
          .innerJoin(user, eq(user.id, ownerAccounts.ownerUserId))
          .where(eq(ownerAccounts.id, accountId))
          .get()) ?? null
      );
    },

    async listAllLocales() {
      return db
        .select({
          id: restaurants.id,
          accountId: restaurants.accountId,
          name: restaurants.name,
          slug: restaurants.slug,
          paused: localePaused,
          createdAt: restaurants.createdAt,
        })
        .from(restaurants)
        .orderBy(asc(restaurants.createdAt), asc(restaurants.id))
        .all();
    },

    async listLocalesByAccount(accountId) {
      const locales = await db
        .select({
          id: restaurants.id,
          accountId: restaurants.accountId,
          name: restaurants.name,
          slug: restaurants.slug,
          paused: localePaused,
          createdAt: restaurants.createdAt,
        })
        .from(restaurants)
        .where(eq(restaurants.accountId, accountId))
        .orderBy(asc(restaurants.createdAt), asc(restaurants.id))
        .all();

      const counts = await db
        .select({ restaurantId: products.restaurantId, total: count() })
        .from(products)
        .groupBy(products.restaurantId)
        .all();
      const byRestaurant = new Map(counts.map((c) => [c.restaurantId, Number(c.total)]));

      return locales.map((loc) => ({
        ...loc,
        productsCount: byRestaurant.get(loc.id) ?? 0,
      }));
    },

    async listAllSubscriptions() {
      return db.select().from(subscriptions).orderBy(desc(subscriptions.createdAt)).all();
    },

    async findLatestSubscription(accountId) {
      return (
        (await db
          .select()
          .from(subscriptions)
          .where(eq(subscriptions.accountId, accountId))
          .orderBy(desc(subscriptions.createdAt))
          .limit(1)
          .get()) ?? null
      );
    },
  };
}
