import { and, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type {
  CouponAudience,
  CouponKind,
  CouponLocaleRef,
  CouponOptionLocale,
  CouponOrderRow,
  CouponScope,
  CouponTargetDetail,
  CustomerActiveCoupon,
  CustomerLinkedCoupon,
} from "@menucito/shared";
import { couponStatus, couponSummary } from "@menucito/shared";
import {
  categories,
  customers,
  localePaused,
  memberRestaurants,
  orders,
  products,
  promoCodeCustomers,
  promoCodeLocales,
  promoCodeTargets,
  promoCodes,
  restaurantSettings,
  restaurants,
  type PromoCodeRow,
} from "../db/schema";
import { translatingUniqueViolations } from "./errors";

export interface CouponTargetRow {
  id: string;
  promoCodeId: string;
  restaurantId: string;
  productId: string | null;
  categoryId: string | null;
}

export interface CouponCustomerLinkRow {
  promoCodeId: string;
  phone: string;
  extraUses: number;
  linkedAt: Date;
  linkedByMemberId: string | null;
  whatsappOpenedAt: Date | null;
  whatsappOpenedByMemberId: string | null;
}

export interface OfferCustomerRow {
  id: string;
  name: string;
  phone: string;
  whatsappOptOut: boolean;
  whatsappOptInAt: number | null;
}

export interface CouponUsageCounts {
  usedCount: number;
  totalOrdersCount: number;
}

export interface CouponStats {
  totalDiscountCents: number;
  totalSalesCents: number;
}

export interface CreateCouponRowData {
  id: string;
  accountId: string;
  code: string;
  kind: CouponKind;
  value: number;
  capCents: number | null;
  scope: CouponScope;
  audience: CouponAudience;
  allLocales: boolean;
  minOrderCents: number | null;
  maxUses: number | null;
  maxUsesPerCustomer: number | null;
  startsAt: string | null;
  endsAt: string | null;
  active: boolean;
  now: Date;
  restaurantIds: string[];
  targets: { id: string; restaurantId: string; productId: string | null; categoryId: string | null }[];
  customerPhones: string[];
  linkedByMemberId: string | null;
}

export interface UpdateCouponRowData {
  code?: string;
  kind?: CouponKind;
  value?: number;
  capCents?: number | null;
  scope?: CouponScope;
  audience?: CouponAudience;
  allLocales?: boolean;
  minOrderCents?: number | null;
  maxUses?: number | null;
  maxUsesPerCustomer?: number | null;
  startsAt?: string | null;
  endsAt?: string | null;
  active?: boolean;
  updatedAt: Date;
  replaceLocales?: string[];
  replaceTargets?: { id: string; restaurantId: string; productId: string | null; categoryId: string | null }[];
  replaceCustomerPhones?: { phones: string[]; linkedByMemberId: string | null };
}

export interface CouponsRepository {
  listAccountLocales(accountId: string): Promise<CouponLocaleRef[]>;
  listMemberLocaleIds(accountId: string, memberId: string, allLocales: boolean, isOwner: boolean): Promise<string[]>;
  listByAccount(accountId: string): Promise<PromoCodeRow[]>;
  findById(accountId: string, id: string): Promise<PromoCodeRow | null>;
  findByCode(accountId: string, code: string): Promise<PromoCodeRow | null>;
  listLocaleIdsByCoupon(couponIds: readonly string[]): Promise<Map<string, string[]>>;
  listTargetsByCoupon(couponId: string): Promise<CouponTargetRow[]>;
  listTargetsDetailed(couponId: string): Promise<CouponTargetDetail[]>;
  listCustomerLinks(couponId: string): Promise<CouponCustomerLinkRow[]>;
  findCustomerLink(couponId: string, phone: string): Promise<CouponCustomerLinkRow | null>;
  listCustomerPhonesByCoupon(couponIds: readonly string[]): Promise<Map<string, string[]>>;
  usageCountsByCoupon(couponIds: readonly string[]): Promise<Map<string, CouponUsageCounts>>;
  countActiveUses(couponId: string): Promise<number>;
  countActiveUsesByPhone(couponId: string, phone: string): Promise<number>;
  countActiveUsesGroupedByPhone(couponId: string): Promise<Map<string, number>>;
  statsForLocales(couponId: string, restaurantIds: readonly string[]): Promise<CouponStats>;
  listOrders(
    couponId: string,
    restaurantIds: readonly string[],
    page: number,
    pageSize: number,
  ): Promise<{ items: CouponOrderRow[]; total: number }>;
  listOptions(restaurantIds: readonly string[]): Promise<CouponOptionLocale[]>;
  searchCustomers(
    restaurantIds: readonly string[],
    query?: string,
  ): Promise<{ phone: string; name: string; restaurantId: string; restaurantName: string }[]>;
  findCustomerNamesByPhones(
    restaurantIds: readonly string[],
    phones: readonly string[],
  ): Promise<Map<string, { name: string; locales: string[] }>>;
  hasAnyActiveCouponForRestaurant(accountId: string, restaurantId: string, todayKey: string): Promise<boolean>;
  validateTargetsExist(
    accountId: string,
    targets: readonly { restaurantId: string; productId: string | null; categoryId: string | null }[],
  ): Promise<boolean>;
  insert(data: CreateCouponRowData): Promise<void>;
  update(couponId: string, data: UpdateCouponRowData): Promise<void>;
  delete(couponId: string): Promise<void>;
  /** Deletes promo_code_customers links for `phone` across `accountId` when no locale still has that customer. */
  cleanupOrphanedPhoneLinks(accountId: string, phone: string): Promise<void>;
  /** Moves promo_code_customers links from `oldPhone` to `newPhone` when no locale still has `oldPhone`. */
  migrateOrphanedPhoneLinks(accountId: string, oldPhone: string, newPhone: string): Promise<void>;
  // Spec 28b: offers, special coupons, WhatsApp opened state & message template
  findCustomersByIds(restaurantId: string, ids: readonly string[]): Promise<OfferCustomerRow[]>;
  findCustomersByPhones(restaurantId: string, phones: readonly string[]): Promise<Map<string, OfferCustomerRow>>;
  upsertCustomerLinks(
    couponId: string,
    rows: readonly { phone: string; extraUses: number; linkedAt: Date; linkedByMemberId: string | null }[],
  ): Promise<void>;
  insertSpecialBatch(items: readonly CreateCouponRowData[]): Promise<void>;
  markWhatsappOpened(couponId: string, phone: string, openedAt: Date, memberId: string): Promise<void>;
  getCouponMessage(restaurantId: string): Promise<string | null>;
  setCouponMessage(restaurantId: string, message: string | null, updatedAt: Date): Promise<void>;
  findActiveCouponsByPhones(
    accountId: string,
    restaurantId: string,
    phones: readonly string[],
    now: Date,
  ): Promise<Map<string, CustomerActiveCoupon>>;
  listLinkedCouponsForPhone(
    accountId: string,
    restaurantId: string,
    phone: string,
    now: Date,
  ): Promise<CustomerLinkedCoupon[]>;
}

const CHUNK = 50;

export function createCouponsRepository(d1: D1Database): CouponsRepository {
  const db = drizzle(d1);

  /** Subquery with the ids of an account's coupons, so the statement never hits D1's bound-parameter cap. */
  const accountCouponIds = (accountId: string) =>
    db.select({ id: promoCodes.id }).from(promoCodes).where(eq(promoCodes.accountId, accountId));

  return {
    async listAccountLocales(accountId) {
      return db
        .select({
          id: restaurants.id,
          name: restaurants.name,
          paused: localePaused,
        })
        .from(restaurants)
        .where(eq(restaurants.accountId, accountId))
        .orderBy(restaurants.createdAt)
        .all();
    },

    async listMemberLocaleIds(accountId, memberId, allLocales, isOwner) {
      if (isOwner || allLocales) {
        const rows = await db
          .select({ id: restaurants.id })
          .from(restaurants)
          .where(eq(restaurants.accountId, accountId))
          .orderBy(restaurants.createdAt)
          .all();
        return rows.map((r) => r.id);
      }
      const rows = await db
        .select({ id: memberRestaurants.restaurantId })
        .from(memberRestaurants)
        .innerJoin(restaurants, eq(restaurants.id, memberRestaurants.restaurantId))
        .where(and(eq(memberRestaurants.memberId, memberId), eq(restaurants.accountId, accountId)))
        .orderBy(restaurants.createdAt)
        .all();
      return rows.map((r) => r.id);
    },

    async listByAccount(accountId) {
      return db
        .select()
        .from(promoCodes)
        .where(eq(promoCodes.accountId, accountId))
        .orderBy(desc(promoCodes.createdAt))
        .all();
    },

    async findById(accountId, id) {
      const row = await db
        .select()
        .from(promoCodes)
        .where(and(eq(promoCodes.accountId, accountId), eq(promoCodes.id, id)))
        .get();
      return row ?? null;
    },

    async findByCode(accountId, code) {
      const row = await db
        .select()
        .from(promoCodes)
        .where(and(eq(promoCodes.accountId, accountId), sql`lower(${promoCodes.code}) = lower(${code})`))
        .get();
      return row ?? null;
    },

    async listLocaleIdsByCoupon(couponIds) {
      const result = new Map<string, string[]>();
      for (let i = 0; i < couponIds.length; i += CHUNK) {
        const chunk = couponIds.slice(i, i + CHUNK);
        if (chunk.length === 0) continue;
        const rows = await db
          .select()
          .from(promoCodeLocales)
          .where(inArray(promoCodeLocales.promoCodeId, chunk))
          .all();
        for (const row of rows) {
          const list = result.get(row.promoCodeId) ?? [];
          list.push(row.restaurantId);
          result.set(row.promoCodeId, list);
        }
      }
      return result;
    },

    async listTargetsByCoupon(couponId) {
      return db
        .select()
        .from(promoCodeTargets)
        .where(eq(promoCodeTargets.promoCodeId, couponId))
        .all();
    },

    async listTargetsDetailed(couponId) {
      const rows = await db
        .select({
          id: promoCodeTargets.id,
          restaurantId: promoCodeTargets.restaurantId,
          restaurantName: restaurants.name,
          productId: promoCodeTargets.productId,
          productName: products.name,
          categoryId: promoCodeTargets.categoryId,
          categoryName: categories.name,
        })
        .from(promoCodeTargets)
        .innerJoin(restaurants, eq(restaurants.id, promoCodeTargets.restaurantId))
        .leftJoin(products, eq(products.id, promoCodeTargets.productId))
        .leftJoin(categories, eq(categories.id, promoCodeTargets.categoryId))
        .where(eq(promoCodeTargets.promoCodeId, couponId))
        .all();
      return rows;
    },

    async listCustomerLinks(couponId) {
      return db
        .select()
        .from(promoCodeCustomers)
        .where(eq(promoCodeCustomers.promoCodeId, couponId))
        .orderBy(desc(promoCodeCustomers.linkedAt))
        .all();
    },

    async findCustomerLink(couponId, phone) {
      const row = await db
        .select()
        .from(promoCodeCustomers)
        .where(and(eq(promoCodeCustomers.promoCodeId, couponId), eq(promoCodeCustomers.phone, phone)))
        .get();
      return row ?? null;
    },

    async listCustomerPhonesByCoupon(couponIds) {
      const result = new Map<string, string[]>();
      for (let i = 0; i < couponIds.length; i += CHUNK) {
        const chunk = couponIds.slice(i, i + CHUNK);
        if (chunk.length === 0) continue;
        const rows = await db
          .select({ promoCodeId: promoCodeCustomers.promoCodeId, phone: promoCodeCustomers.phone })
          .from(promoCodeCustomers)
          .where(inArray(promoCodeCustomers.promoCodeId, chunk))
          .all();
        for (const row of rows) {
          const list = result.get(row.promoCodeId) ?? [];
          list.push(row.phone);
          result.set(row.promoCodeId, list);
        }
      }
      return result;
    },

    async usageCountsByCoupon(couponIds) {
      const result = new Map<string, CouponUsageCounts>();
      for (let i = 0; i < couponIds.length; i += CHUNK) {
        const chunk = couponIds.slice(i, i + CHUNK);
        if (chunk.length === 0) continue;
        const rows = await db
          .select({
            promoCodeId: orders.promoCodeId,
            totalOrdersCount: sql<number>`count(*)`,
            usedCount: sql<number>`SUM(CASE WHEN ${orders.status} != 'cancelled' THEN 1 ELSE 0 END)`,
          })
          .from(orders)
          .where(inArray(orders.promoCodeId, chunk))
          .groupBy(orders.promoCodeId)
          .all();
        for (const row of rows) {
          if (row.promoCodeId) {
            result.set(row.promoCodeId, {
              usedCount: Number(row.usedCount ?? 0),
              totalOrdersCount: Number(row.totalOrdersCount ?? 0),
            });
          }
        }
      }
      return result;
    },

    async countActiveUses(couponId) {
      const row = await db
        .select({ c: count() })
        .from(orders)
        .where(and(eq(orders.promoCodeId, couponId), ne(orders.status, "cancelled")))
        .get();
      return Number(row?.c ?? 0);
    },

    async countActiveUsesByPhone(couponId, phone) {
      const row = await db
        .select({ c: count() })
        .from(orders)
        .where(and(eq(orders.promoCodeId, couponId), eq(orders.customerPhone, phone), ne(orders.status, "cancelled")))
        .get();
      return Number(row?.c ?? 0);
    },

    async countActiveUsesGroupedByPhone(couponId) {
      const rows = await db
        .select({
          phone: orders.customerPhone,
          c: count(),
        })
        .from(orders)
        .where(and(eq(orders.promoCodeId, couponId), ne(orders.status, "cancelled")))
        .groupBy(orders.customerPhone)
        .all();
      const map = new Map<string, number>();
      for (const row of rows) map.set(row.phone, Number(row.c ?? 0));
      return map;
    },

    async statsForLocales(couponId, restaurantIds) {
      if (restaurantIds.length === 0) return { totalDiscountCents: 0, totalSalesCents: 0 };
      const row = await db
        .select({
          totalDiscountCents: sql<number>`COALESCE(SUM(${orders.discountCents}), 0)`,
          totalSalesCents: sql<number>`COALESCE(SUM(${orders.subtotalCents} - ${orders.discountCents}), 0)`,
        })
        .from(orders)
        .where(
          and(
            eq(orders.promoCodeId, couponId),
            ne(orders.status, "cancelled"),
            inArray(orders.restaurantId, [...restaurantIds]),
          ),
        )
        .get();
      return {
        totalDiscountCents: Number(row?.totalDiscountCents ?? 0),
        totalSalesCents: Number(row?.totalSalesCents ?? 0),
      };
    },

    async listOrders(couponId, restaurantIds, page, pageSize) {
      if (restaurantIds.length === 0) return { items: [], total: 0 };
      const where = and(eq(orders.promoCodeId, couponId), inArray(orders.restaurantId, [...restaurantIds]));
      const [totalRow, rows] = await Promise.all([
        db.select({ c: count() }).from(orders).where(where).get(),
        db
          .select({
            id: orders.id,
            number: orders.number,
            restaurantId: orders.restaurantId,
            restaurantName: restaurants.name,
            customerName: orders.customerName,
            customerPhone: orders.customerPhone,
            status: orders.status,
            subtotalCents: orders.subtotalCents,
            discountCents: orders.discountCents,
            totalCents: orders.totalCents,
            createdAt: orders.createdAt,
          })
          .from(orders)
          .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
          .where(where)
          .orderBy(desc(orders.createdAt))
          .limit(pageSize)
          .offset((page - 1) * pageSize)
          .all(),
      ]);
      return {
        total: Number(totalRow?.c ?? 0),
        items: rows.map((r) => ({
          ...r,
          createdAt: r.createdAt.getTime(),
        })),
      };
    },

    async listOptions(restaurantIds) {
      if (restaurantIds.length === 0) return [];
      const [localeRows, catRows, prodRows] = await Promise.all([
        db
          .select({ id: restaurants.id, name: restaurants.name, paused: localePaused })
          .from(restaurants)
          .where(inArray(restaurants.id, [...restaurantIds]))
          .orderBy(restaurants.createdAt)
          .all(),
        db
          .select({
            id: categories.id,
            restaurantId: categories.restaurantId,
            name: categories.name,
            position: categories.position,
          })
          .from(categories)
          .where(inArray(categories.restaurantId, [...restaurantIds]))
          .orderBy(categories.position, categories.createdAt)
          .all(),
        db
          .select({
            id: products.id,
            restaurantId: products.restaurantId,
            categoryId: products.categoryId,
            name: products.name,
            priceCents: products.priceCents,
            position: products.position,
          })
          .from(products)
          .where(inArray(products.restaurantId, [...restaurantIds]))
          .orderBy(products.position, products.createdAt)
          .all(),
      ]);

      const catNameById = new Map(catRows.map((c) => [c.id, c.name]));
      const prodsByCat = new Map<string, typeof prodRows>();
      for (const p of prodRows) {
        const list = prodsByCat.get(p.categoryId) ?? [];
        list.push(p);
        prodsByCat.set(p.categoryId, list);
      }
      const catsByLocale = new Map<string, typeof catRows>();
      for (const c of catRows) {
        const list = catsByLocale.get(c.restaurantId) ?? [];
        list.push(c);
        catsByLocale.set(c.restaurantId, list);
      }

      return localeRows.map((loc) => ({
        id: loc.id,
        name: loc.name,
        paused: loc.paused,
        categories: (catsByLocale.get(loc.id) ?? []).map((cat) => ({
          id: cat.id,
          name: cat.name,
          products: (prodsByCat.get(cat.id) ?? []).map((p) => ({
            id: p.id,
            name: p.name,
            categoryId: p.categoryId,
            categoryName: catNameById.get(p.categoryId) ?? "",
            priceCents: p.priceCents,
          })),
        })),
      }));
    },

    async searchCustomers(restaurantIds, query) {
      if (restaurantIds.length === 0) return [];
      const q = query?.trim().toLowerCase() ?? "";
      // Only a query without letters searches phones: the "2" of "Juan 2" must not match every number.
      const digits = /\p{L}/u.test(q) ? "" : q.replace(/\D/g, "");
      const rows = await db
        .select({
          phone: customers.phone,
          name: customers.name,
          restaurantId: customers.restaurantId,
          restaurantName: restaurants.name,
        })
        .from(customers)
        .innerJoin(restaurants, eq(restaurants.id, customers.restaurantId))
        .where(
          q
            ? and(
                inArray(customers.restaurantId, [...restaurantIds]),
                digits
                  ? sql`(lower(${customers.name}) LIKE ${`%${q}%`} OR ${customers.phone} LIKE ${`%${digits}%`})`
                  : sql`lower(${customers.name}) LIKE ${`%${q}%`}`,
              )
            : inArray(customers.restaurantId, [...restaurantIds]),
        )
        .orderBy(restaurants.createdAt, customers.name)
        .limit(100)
        .all();
      return rows;
    },

    async findCustomerNamesByPhones(restaurantIds, phones) {
      const result = new Map<string, { name: string; locales: string[] }>();
      if (restaurantIds.length === 0 || phones.length === 0) return result;
      for (let i = 0; i < phones.length; i += CHUNK) {
        const chunk = phones.slice(i, i + CHUNK);
        const rows = await db
          .select({
            phone: customers.phone,
            name: customers.name,
            restaurantName: restaurants.name,
          })
          .from(customers)
          .innerJoin(restaurants, eq(restaurants.id, customers.restaurantId))
          .where(and(inArray(customers.restaurantId, [...restaurantIds]), inArray(customers.phone, chunk)))
          .orderBy(restaurants.createdAt)
          .all();
        for (const row of rows) {
          const existing = result.get(row.phone);
          if (!existing) {
            result.set(row.phone, { name: row.name, locales: [row.restaurantName] });
          } else if (!existing.locales.includes(row.restaurantName)) {
            existing.locales.push(row.restaurantName);
          }
        }
      }
      return result;
    },

    async hasAnyActiveCouponForRestaurant(accountId, restaurantId, todayKey) {
      const rows = await db
        .select({
          id: promoCodes.id,
          maxUses: promoCodes.maxUses,
          usedCount: sql<number>`(SELECT count(*) FROM orders o WHERE o.promo_code_id = promo_codes.id AND o.status != 'cancelled')`,
        })
        .from(promoCodes)
        .where(
          and(
            eq(promoCodes.accountId, accountId),
            eq(promoCodes.active, true),
            sql`(${promoCodes.startsAt} IS NULL OR ${promoCodes.startsAt} <= ${todayKey})`,
            sql`(${promoCodes.endsAt} IS NULL OR ${promoCodes.endsAt} >= ${todayKey})`,
            sql`(${promoCodes.allLocales} = 1 OR EXISTS (SELECT 1 FROM promo_code_locales pcl WHERE pcl.promo_code_id = promo_codes.id AND pcl.restaurant_id = ${restaurantId}))`,
          ),
        )
        .all();

      return rows.some((r) => r.maxUses === null || Number(r.usedCount ?? 0) < r.maxUses);
    },

    async validateTargetsExist(accountId, targets) {
      if (targets.length === 0) return true;
      const productTargets = targets.filter((t) => t.productId !== null);
      const categoryTargets = targets.filter((t) => t.categoryId !== null);

      if (productTargets.length > 0) {
        const ids = [...new Set(productTargets.map((t) => t.productId!))];
        const byId = new Map<string, string>();
        for (let i = 0; i < ids.length; i += CHUNK) {
          const rows = await db
            .select({ id: products.id, restaurantId: products.restaurantId })
            .from(products)
            .innerJoin(restaurants, eq(restaurants.id, products.restaurantId))
            .where(and(eq(restaurants.accountId, accountId), inArray(products.id, ids.slice(i, i + CHUNK))))
            .all();
          for (const row of rows) byId.set(row.id, row.restaurantId);
        }
        for (const t of productTargets) {
          if (byId.get(t.productId!) !== t.restaurantId) return false;
        }
      }

      if (categoryTargets.length > 0) {
        const ids = [...new Set(categoryTargets.map((t) => t.categoryId!))];
        const byId = new Map<string, string>();
        for (let i = 0; i < ids.length; i += CHUNK) {
          const rows = await db
            .select({ id: categories.id, restaurantId: categories.restaurantId })
            .from(categories)
            .innerJoin(restaurants, eq(restaurants.id, categories.restaurantId))
            .where(and(eq(restaurants.accountId, accountId), inArray(categories.id, ids.slice(i, i + CHUNK))))
            .all();
          for (const row of rows) byId.set(row.id, row.restaurantId);
        }
        for (const t of categoryTargets) {
          if (byId.get(t.categoryId!) !== t.restaurantId) return false;
        }
      }

      return true;
    },

    async insert(data) {
      type BatchStatement = Parameters<typeof db.batch>[0][number];
      const statements: BatchStatement[] = [
        db.insert(promoCodes).values({
          id: data.id,
          accountId: data.accountId,
          code: data.code,
          kind: data.kind,
          value: data.value,
          capCents: data.capCents,
          scope: data.scope,
          audience: data.audience,
          allLocales: data.allLocales,
          minOrderCents: data.minOrderCents,
          maxUses: data.maxUses,
          maxUsesPerCustomer: data.maxUsesPerCustomer,
          startsAt: data.startsAt,
          endsAt: data.endsAt,
          active: data.active,
          createdAt: data.now,
          updatedAt: data.now,
        }),
      ];

      for (const restaurantId of data.restaurantIds) {
        statements.push(db.insert(promoCodeLocales).values({ promoCodeId: data.id, restaurantId }));
      }
      for (const target of data.targets) {
        statements.push(
          db.insert(promoCodeTargets).values({
            id: target.id,
            promoCodeId: data.id,
            restaurantId: target.restaurantId,
            productId: target.productId,
            categoryId: target.categoryId,
          }),
        );
      }
      for (const phone of data.customerPhones) {
        statements.push(
          db.insert(promoCodeCustomers).values({
            promoCodeId: data.id,
            phone,
            extraUses: 0,
            linkedAt: data.now,
            linkedByMemberId: data.linkedByMemberId,
          }),
        );
      }

      await translatingUniqueViolations(() => db.batch(statements as [BatchStatement, ...BatchStatement[]]));
    },

    async update(couponId, data) {
      type BatchStatement = Parameters<typeof db.batch>[0][number];
      const set: Partial<typeof promoCodes.$inferInsert> = { updatedAt: data.updatedAt };
      if (data.code !== undefined) set.code = data.code;
      if (data.kind !== undefined) set.kind = data.kind;
      if (data.value !== undefined) set.value = data.value;
      if (data.capCents !== undefined) set.capCents = data.capCents;
      if (data.scope !== undefined) set.scope = data.scope;
      if (data.audience !== undefined) set.audience = data.audience;
      if (data.allLocales !== undefined) set.allLocales = data.allLocales;
      if (data.minOrderCents !== undefined) set.minOrderCents = data.minOrderCents;
      if (data.maxUses !== undefined) set.maxUses = data.maxUses;
      if (data.maxUsesPerCustomer !== undefined) set.maxUsesPerCustomer = data.maxUsesPerCustomer;
      if (data.startsAt !== undefined) set.startsAt = data.startsAt;
      if (data.endsAt !== undefined) set.endsAt = data.endsAt;
      if (data.active !== undefined) set.active = data.active;

      const statements: BatchStatement[] = [db.update(promoCodes).set(set).where(eq(promoCodes.id, couponId))];

      if (data.replaceLocales !== undefined) {
        statements.push(db.delete(promoCodeLocales).where(eq(promoCodeLocales.promoCodeId, couponId)));
        for (const restaurantId of data.replaceLocales) {
          statements.push(db.insert(promoCodeLocales).values({ promoCodeId: couponId, restaurantId }));
        }
      }

      if (data.replaceTargets !== undefined) {
        statements.push(db.delete(promoCodeTargets).where(eq(promoCodeTargets.promoCodeId, couponId)));
        for (const target of data.replaceTargets) {
          statements.push(
            db.insert(promoCodeTargets).values({
              id: target.id,
              promoCodeId: couponId,
              restaurantId: target.restaurantId,
              productId: target.productId,
              categoryId: target.categoryId,
            }),
          );
        }
      }

      if (data.replaceCustomerPhones !== undefined) {
        // Preserve `extra_uses` and `linked_at` for phones that stay linked; remove dropped ones and insert new ones.
        const existing = await db
          .select({ phone: promoCodeCustomers.phone })
          .from(promoCodeCustomers)
          .where(eq(promoCodeCustomers.promoCodeId, couponId))
          .all();
        const existingSet = new Set(existing.map((r) => r.phone));
        const nextSet = new Set(data.replaceCustomerPhones.phones);

        const toRemove = [...existingSet].filter((p) => !nextSet.has(p));
        const toAdd = [...nextSet].filter((p) => !existingSet.has(p));

        for (let i = 0; i < toRemove.length; i += CHUNK) {
          statements.push(
            db
              .delete(promoCodeCustomers)
              .where(
                and(
                  eq(promoCodeCustomers.promoCodeId, couponId),
                  inArray(promoCodeCustomers.phone, toRemove.slice(i, i + CHUNK)),
                ),
              ),
          );
        }
        for (const phone of toAdd) {
          statements.push(
            db.insert(promoCodeCustomers).values({
              promoCodeId: couponId,
              phone,
              extraUses: 0,
              linkedAt: data.updatedAt,
              linkedByMemberId: data.replaceCustomerPhones.linkedByMemberId,
            }),
          );
        }
      }

      await translatingUniqueViolations(() => db.batch(statements as [BatchStatement, ...BatchStatement[]]));
    },

    async delete(couponId) {
      await db.delete(promoCodes).where(eq(promoCodes.id, couponId));
    },

    async cleanupOrphanedPhoneLinks(accountId, phone) {
      const remaining = await db
        .select({ c: count() })
        .from(customers)
        .innerJoin(restaurants, eq(restaurants.id, customers.restaurantId))
        .where(and(eq(restaurants.accountId, accountId), eq(customers.phone, phone)))
        .get();
      if (Number(remaining?.c ?? 0) > 0) return;

      await db
        .delete(promoCodeCustomers)
        .where(and(inArray(promoCodeCustomers.promoCodeId, accountCouponIds(accountId)), eq(promoCodeCustomers.phone, phone)));
    },

    async migrateOrphanedPhoneLinks(accountId, oldPhone, newPhone) {
      if (oldPhone === newPhone) return;
      const remaining = await db
        .select({ c: count() })
        .from(customers)
        .innerJoin(restaurants, eq(restaurants.id, customers.restaurantId))
        .where(and(eq(restaurants.accountId, accountId), eq(customers.phone, oldPhone)))
        .get();
      if (Number(remaining?.c ?? 0) > 0) return;

      const couponIds = accountCouponIds(accountId);
      const oldLinks = await db
        .select()
        .from(promoCodeCustomers)
        .where(and(inArray(promoCodeCustomers.promoCodeId, couponIds), eq(promoCodeCustomers.phone, oldPhone)))
        .all();
      if (oldLinks.length === 0) return;

      const existingNewLinks = await db
        .select()
        .from(promoCodeCustomers)
        .where(and(inArray(promoCodeCustomers.promoCodeId, couponIds), eq(promoCodeCustomers.phone, newPhone)))
        .all();
      const newByCoupon = new Map(existingNewLinks.map((l) => [l.promoCodeId, l]));

      type BatchStatement = Parameters<typeof db.batch>[0][number];
      const statements: BatchStatement[] = [];
      for (const oldLink of oldLinks) {
        const existingNew = newByCoupon.get(oldLink.promoCodeId);
        if (existingNew) {
          if (oldLink.extraUses > existingNew.extraUses) {
            statements.push(
              db
                .update(promoCodeCustomers)
                .set({ extraUses: oldLink.extraUses })
                .where(and(eq(promoCodeCustomers.promoCodeId, oldLink.promoCodeId), eq(promoCodeCustomers.phone, newPhone))),
            );
          }
          statements.push(
            db
              .delete(promoCodeCustomers)
              .where(and(eq(promoCodeCustomers.promoCodeId, oldLink.promoCodeId), eq(promoCodeCustomers.phone, oldPhone))),
          );
        } else {
          statements.push(
            db
              .update(promoCodeCustomers)
              .set({ phone: newPhone })
              .where(and(eq(promoCodeCustomers.promoCodeId, oldLink.promoCodeId), eq(promoCodeCustomers.phone, oldPhone))),
          );
        }
      }

      if (statements.length > 0) {
        await db.batch(statements as [BatchStatement, ...BatchStatement[]]);
      }
    },

    async findCustomersByIds(restaurantId, ids) {
      const out: OfferCustomerRow[] = [];
      for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        if (chunk.length === 0) continue;
        const rows = await db
          .select({
            id: customers.id,
            name: customers.name,
            phone: customers.phone,
            whatsappOptOut: customers.whatsappOptOut,
            whatsappOptInAt: customers.whatsappOptInAt,
          })
          .from(customers)
          .where(and(eq(customers.restaurantId, restaurantId), inArray(customers.id, chunk)))
          .all();
        for (const r of rows) {
          out.push({
            id: r.id,
            name: r.name,
            phone: r.phone,
            whatsappOptOut: Boolean(r.whatsappOptOut),
            whatsappOptInAt: r.whatsappOptInAt ? r.whatsappOptInAt.getTime() : null,
          });
        }
      }
      return out;
    },

    async findCustomersByPhones(restaurantId, phones) {
      const map = new Map<string, OfferCustomerRow>();
      for (let i = 0; i < phones.length; i += CHUNK) {
        const chunk = phones.slice(i, i + CHUNK);
        if (chunk.length === 0) continue;
        const rows = await db
          .select({
            id: customers.id,
            name: customers.name,
            phone: customers.phone,
            whatsappOptOut: customers.whatsappOptOut,
            whatsappOptInAt: customers.whatsappOptInAt,
          })
          .from(customers)
          .where(and(eq(customers.restaurantId, restaurantId), inArray(customers.phone, chunk)))
          .all();
        for (const r of rows) {
          map.set(r.phone, {
            id: r.id,
            name: r.name,
            phone: r.phone,
            whatsappOptOut: Boolean(r.whatsappOptOut),
            whatsappOptInAt: r.whatsappOptInAt ? r.whatsappOptInAt.getTime() : null,
          });
        }
      }
      return map;
    },

    async upsertCustomerLinks(couponId, rows) {
      if (rows.length === 0) return;
      type BatchStatement = Parameters<typeof db.batch>[0][number];
      const statements: BatchStatement[] = [];
      for (const row of rows) {
        // `extraUses` is an absolute value, so two offers at the same time end in the same state.
        statements.push(
          db
            .insert(promoCodeCustomers)
            .values({ promoCodeId: couponId, ...row })
            .onConflictDoUpdate({
              target: [promoCodeCustomers.promoCodeId, promoCodeCustomers.phone],
              set: { extraUses: row.extraUses },
            }),
        );
      }
      await db.batch(statements as [BatchStatement, ...BatchStatement[]]);
    },

    async insertSpecialBatch(items) {
      if (items.length === 0) return;
      type BatchStatement = Parameters<typeof db.batch>[0][number];
      const statements: BatchStatement[] = [];
      for (const data of items) {
        statements.push(
          db.insert(promoCodes).values({
            id: data.id,
            accountId: data.accountId,
            code: data.code,
            kind: data.kind,
            value: data.value,
            capCents: data.capCents,
            scope: data.scope,
            audience: data.audience,
            allLocales: data.allLocales,
            minOrderCents: data.minOrderCents,
            maxUses: data.maxUses,
            maxUsesPerCustomer: data.maxUsesPerCustomer,
            startsAt: data.startsAt,
            endsAt: data.endsAt,
            active: data.active,
            createdAt: data.now,
            updatedAt: data.now,
          }),
        );
        for (const restaurantId of data.restaurantIds) {
          statements.push(db.insert(promoCodeLocales).values({ promoCodeId: data.id, restaurantId }));
        }
        for (const phone of data.customerPhones) {
          statements.push(
            db.insert(promoCodeCustomers).values({
              promoCodeId: data.id,
              phone,
              extraUses: 0,
              linkedAt: data.now,
              linkedByMemberId: data.linkedByMemberId,
            }),
          );
        }
      }
      await translatingUniqueViolations(() => db.batch(statements as [BatchStatement, ...BatchStatement[]]));
    },

    async markWhatsappOpened(couponId, phone, openedAt, memberId) {
      await db
        .update(promoCodeCustomers)
        .set({ whatsappOpenedAt: openedAt, whatsappOpenedByMemberId: memberId })
        .where(and(eq(promoCodeCustomers.promoCodeId, couponId), eq(promoCodeCustomers.phone, phone)));
    },

    async getCouponMessage(restaurantId) {
      const row = await db
        .select({ couponMessage: restaurantSettings.couponMessage })
        .from(restaurantSettings)
        .where(eq(restaurantSettings.restaurantId, restaurantId))
        .get();
      return row?.couponMessage ?? null;
    },

    async setCouponMessage(restaurantId, message, updatedAt) {
      await db
        .insert(restaurantSettings)
        .values({ restaurantId, couponMessage: message, updatedAt })
        .onConflictDoUpdate({
          target: restaurantSettings.restaurantId,
          set: { couponMessage: message, updatedAt },
        });
    },

    async findActiveCouponsByPhones(accountId, restaurantId, phones, now) {
      const result = new Map<string, CustomerActiveCoupon>();
      if (phones.length === 0) return result;
      const rows: {
        phone: string;
        linkedAt: Date;
        whatsappOpenedAt: Date | null;
        coupon: PromoCodeRow;
      }[] = [];
      for (let i = 0; i < phones.length; i += CHUNK) {
        const chunk = phones.slice(i, i + CHUNK);
        const batch = await db
          .select({
            phone: promoCodeCustomers.phone,
            linkedAt: promoCodeCustomers.linkedAt,
            whatsappOpenedAt: promoCodeCustomers.whatsappOpenedAt,
            coupon: promoCodes,
          })
          .from(promoCodeCustomers)
          .innerJoin(promoCodes, eq(promoCodes.id, promoCodeCustomers.promoCodeId))
          .where(
            and(
              eq(promoCodes.accountId, accountId),
              eq(promoCodes.active, true),
              inArray(promoCodeCustomers.phone, chunk),
            ),
          )
          .orderBy(desc(promoCodeCustomers.linkedAt))
          .all();
        rows.push(...batch);
      }
      if (rows.length === 0) return result;
      const couponIds = [...new Set(rows.map((r) => r.coupon.id))];
      const [localeIdsMap, usageMap] = await Promise.all([
        this.listLocaleIdsByCoupon(couponIds),
        this.usageCountsByCoupon(couponIds),
      ]);
      // Sort across chunks by most recent link first.
      rows.sort((a, b) => b.linkedAt.getTime() - a.linkedAt.getTime());
      for (const r of rows) {
        if (result.has(r.phone)) continue;
        if (!r.coupon.allLocales && !(localeIdsMap.get(r.coupon.id) ?? []).includes(restaurantId)) continue;
        const usedCount = usageMap.get(r.coupon.id)?.usedCount ?? 0;
        const status = couponStatus(
          {
            active: r.coupon.active,
            startsAt: r.coupon.startsAt,
            endsAt: r.coupon.endsAt,
            maxUses: r.coupon.maxUses,
            usedCount,
          },
          now,
        );
        if (status !== "active") continue;
        result.set(r.phone, {
          id: r.coupon.id,
          code: r.coupon.code,
          summary: couponSummary({
            kind: r.coupon.kind as CouponKind,
            value: r.coupon.value,
            capCents: r.coupon.capCents,
          }),
          endsAt: r.coupon.endsAt,
          whatsappOpenedAt: r.whatsappOpenedAt ? r.whatsappOpenedAt.getTime() : null,
        });
      }
      return result;
    },

    async listLinkedCouponsForPhone(accountId, restaurantId, phone, now) {
      const rows = await db
        .select({
          extraUses: promoCodeCustomers.extraUses,
          linkedAt: promoCodeCustomers.linkedAt,
          whatsappOpenedAt: promoCodeCustomers.whatsappOpenedAt,
          coupon: promoCodes,
        })
        .from(promoCodeCustomers)
        .innerJoin(promoCodes, eq(promoCodes.id, promoCodeCustomers.promoCodeId))
        .where(and(eq(promoCodes.accountId, accountId), eq(promoCodeCustomers.phone, phone)))
        .orderBy(desc(promoCodeCustomers.linkedAt))
        .all();
      if (rows.length === 0) return [];
      const couponIds = rows.map((r) => r.coupon.id);
      const [localeIdsMap, usageMap] = await Promise.all([
        this.listLocaleIdsByCoupon(couponIds),
        this.usageCountsByCoupon(couponIds),
      ]);
      const phoneOrders = await db
        .select({ promoCodeId: orders.promoCodeId, c: count() })
        .from(orders)
        .where(
          and(
            inArray(orders.promoCodeId, couponIds),
            eq(orders.customerPhone, phone),
            ne(orders.status, "cancelled"),
          ),
        )
        .groupBy(orders.promoCodeId)
        .all();
      const phoneUsageMap = new Map<string, number>();
      for (const po of phoneOrders) {
        if (po.promoCodeId) phoneUsageMap.set(po.promoCodeId, Number(po.c ?? 0));
      }

      const out: CustomerLinkedCoupon[] = [];
      for (const r of rows) {
        if (!r.coupon.allLocales && !(localeIdsMap.get(r.coupon.id) ?? []).includes(restaurantId)) continue;
        const usedTotal = usageMap.get(r.coupon.id)?.usedCount ?? 0;
        const kind = r.coupon.kind as CouponKind;
        out.push({
          id: r.coupon.id,
          code: r.coupon.code,
          kind,
          value: r.coupon.value,
          capCents: r.coupon.capCents,
          scope: r.coupon.scope as CouponScope,
          summary: couponSummary({ kind, value: r.coupon.value, capCents: r.coupon.capCents }),
          endsAt: r.coupon.endsAt,
          status: couponStatus(
            {
              active: r.coupon.active,
              startsAt: r.coupon.startsAt,
              endsAt: r.coupon.endsAt,
              maxUses: r.coupon.maxUses,
              usedCount: usedTotal,
            },
            now,
          ),
          extraUses: r.extraUses,
          usedCount: phoneUsageMap.get(r.coupon.id) ?? 0,
          maxUsesPerCustomer: r.coupon.maxUsesPerCustomer,
          linkedAt: r.linkedAt.getTime(),
          whatsappOpenedAt: r.whatsappOpenedAt ? r.whatsappOpenedAt.getTime() : null,
        });
      }
      return out;
    },
  };
}
