import { and, asc, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { CourierFilterOption, LocaleSummary } from "@menucito/shared";
import {
  memberRestaurants,
  restaurantAppearance,
  restaurantMembers,
  restaurants,
  localePaused,
  rolePermissions,
  roles,
  user,
  type MemberRow,
  type NewMemberRow,
  type RoleRow,
} from "../db/schema";
import { translatingUniqueViolations } from "./errors";

/** A member with its role, account email and assigned locale ids (empty when `allLocales` is true). */
export interface MemberRecord {
  member: MemberRow;
  role: Pick<RoleRow, "id" | "name" | "active" | "isSystem">;
  email: string;
  restaurantIds: string[];
}

/** What the access middleware needs: the member, its role, stored permission keys and accessible locales. */
export interface MemberAccessRecord {
  member: MemberRow;
  role: RoleRow;
  /** Raw stored keys; the caller normalizes them (a key that left the catalog is ignored). */
  permissions: string[];
  /** Locales the member can open, ordered by creation date, then id. */
  locales: LocaleSummary[];
}

export interface ListMembersFilter {
  page: number;
  limit: number;
  courier?: boolean;
  active?: boolean;
  restaurantId?: string;
}

export interface MemberChanges {
  firstName?: string;
  lastName?: string;
  /** `null` clears the phone. */
  phone?: string | null;
  roleId?: string;
  isCourier?: boolean;
  allLocales?: boolean;
  active?: boolean;
  /** Set by plan downgrades (spec 25); a manual (re)activation clears it. */
  planPausedAt?: Date | null;
}

/** `restaurant_members` and `member_restaurants` rows. Account-scoped for management, restaurant-scoped for local operations. */
export interface MembersRepository {
  /**
   * Entry point of every request: the membership of the signed-in user (there is at most one) with
   * its role, permission keys and accessible locales. `null` when the user has no account yet.
   */
  findAccessByUserId(userId: string): Promise<MemberAccessRecord | null>;
  /** Locales a member can open, ordered by creation date, then id. */
  listAccessibleLocales(memberId: string, accountId: string, allLocales: boolean): Promise<LocaleSummary[]>;
  /** Owner first, then by name; also returns the total for the page. Scoped by `accountId`. */
  list(accountId: string, filter: ListMembersFilter): Promise<{ records: MemberRecord[]; total: number }>;
  /** Every courier with access to `restaurantId`, active or not, by name: the options of the "Repartidores" filter. */
  listCourierOptions(restaurantId: string): Promise<CourierFilterOption[]>;
  /** Finds a member in `accountId`. */
  find(accountId: string, id: string): Promise<MemberRecord | null>;
  /** Finds a member who belongs to `restaurantId`'s account AND has access to `restaurantId`. */
  findInRestaurant(restaurantId: string, id: string): Promise<MemberRecord | null>;
  /** Inserts the member and its `member_restaurants` rows in one batch. Throws `UniqueViolationError` on duplicate user. */
  insert(row: NewMemberRow, restaurantIds: readonly string[]): Promise<MemberRecord>;
  /**
   * Applies `changes` and, when `restaurantIds` is given, replaces `member_restaurants` rows, all in one batch.
   * `null` when the member does not exist in `accountId`.
   */
  update(
    accountId: string,
    id: string,
    changes: MemberChanges,
    restaurantIds: readonly string[] | undefined,
    updatedAt: Date,
  ): Promise<MemberRecord | null>;
  /** Deletes the member row; `false` when it does not exist in `accountId`. */
  delete(accountId: string, id: string): Promise<boolean>;
  /** Active members of the account, owner included (plan cap `maxMembers`, spec 25). */
  countActive(accountId: string): Promise<number>;
}

export function createMembersRepository(d1: D1Database): MembersRepository {
  const db = drizzle(d1);

  type BaseMemberRow = {
    member: MemberRow;
    role: Pick<RoleRow, "id" | "name" | "active" | "isSystem">;
    email: string;
  };

  const selectBase = () =>
    db
      .select({
        member: restaurantMembers,
        role: { id: roles.id, name: roles.name, active: roles.active, isSystem: roles.isSystem },
        email: user.email,
      })
      .from(restaurantMembers)
      .innerJoin(roles, eq(roles.id, restaurantMembers.roleId))
      .innerJoin(user, eq(user.id, restaurantMembers.userId));

  async function attachRestaurantIds(rows: BaseMemberRow[]): Promise<MemberRecord[]> {
    if (rows.length === 0) return [];
    const scopedIds = rows.filter((r) => !r.member.allLocales).map((r) => r.member.id);
    const byMember = new Map<string, string[]>();
    if (scopedIds.length > 0) {
      const links = await db
        .select({ memberId: memberRestaurants.memberId, restaurantId: memberRestaurants.restaurantId })
        .from(memberRestaurants)
        .innerJoin(restaurants, eq(restaurants.id, memberRestaurants.restaurantId))
        .where(inArray(memberRestaurants.memberId, scopedIds))
        .orderBy(asc(restaurants.createdAt), asc(restaurants.id))
        .all();
      for (const link of links) {
        const list = byMember.get(link.memberId) ?? [];
        list.push(link.restaurantId);
        byMember.set(link.memberId, list);
      }
    }
    return rows.map((row) => ({
      ...row,
      restaurantIds: row.member.allLocales ? [] : (byMember.get(row.member.id) ?? []),
    }));
  }

  async function listAccessibleLocales(memberId: string, accountId: string, allLocales: boolean): Promise<LocaleSummary[]> {
    if (allLocales) {
      return db
        .select({
          id: restaurants.id,
          name: restaurants.name,
          slug: restaurants.slug,
          logoUrl: restaurantAppearance.logoUrl,
          paused: localePaused,
        })
        .from(restaurants)
        .innerJoin(restaurantAppearance, eq(restaurantAppearance.restaurantId, restaurants.id))
        .where(eq(restaurants.accountId, accountId))
        .orderBy(asc(restaurants.createdAt), asc(restaurants.id))
        .all();
    }
    return db
      .select({
        id: restaurants.id,
        name: restaurants.name,
        slug: restaurants.slug,
        logoUrl: restaurantAppearance.logoUrl,
          paused: localePaused,
      })
      .from(memberRestaurants)
      .innerJoin(restaurants, eq(restaurants.id, memberRestaurants.restaurantId))
      .innerJoin(restaurantAppearance, eq(restaurantAppearance.restaurantId, restaurants.id))
      .where(and(eq(memberRestaurants.memberId, memberId), eq(restaurants.accountId, accountId)))
      .orderBy(asc(restaurants.createdAt), asc(restaurants.id))
      .all();
  }

  const hasAccessToRestaurant = (restaurantId: string): SQL =>
    or(
      eq(restaurantMembers.allLocales, true),
      sql`EXISTS (SELECT 1 FROM member_restaurants mr WHERE mr.member_id = ${restaurantMembers.id} AND mr.restaurant_id = ${restaurantId})`,
    )!;

  async function find(accountId: string, id: string): Promise<MemberRecord | null> {
    const found = await selectBase()
      .where(and(eq(restaurantMembers.accountId, accountId), eq(restaurantMembers.id, id)))
      .get();
    if (!found) return null;
    return (await attachRestaurantIds([found]))[0] ?? null;
  }

  async function findInRestaurant(restaurantId: string, id: string): Promise<MemberRecord | null> {
    const found = await db
      .select({
        member: restaurantMembers,
        role: { id: roles.id, name: roles.name, active: roles.active, isSystem: roles.isSystem },
        email: user.email,
      })
      .from(restaurantMembers)
      .innerJoin(restaurants, and(eq(restaurants.id, restaurantId), eq(restaurants.accountId, restaurantMembers.accountId)))
      .innerJoin(roles, eq(roles.id, restaurantMembers.roleId))
      .innerJoin(user, eq(user.id, restaurantMembers.userId))
      .where(and(eq(restaurantMembers.id, id), hasAccessToRestaurant(restaurantId)))
      .get();
    if (!found) return null;
    return (await attachRestaurantIds([found]))[0] ?? null;
  }

  type BatchStatement = Parameters<typeof db.batch>[0][number];
  const LOCALE_LINKS_PER_STATEMENT = 40;

  const localeLinkStatements = (memberId: string, restaurantIds: readonly string[]): BatchStatement[] => {
    const rows = restaurantIds.map((restaurantId) => ({ memberId, restaurantId }));
    const statements: BatchStatement[] = [];
    for (let start = 0; start < rows.length; start += LOCALE_LINKS_PER_STATEMENT) {
      statements.push(db.insert(memberRestaurants).values(rows.slice(start, start + LOCALE_LINKS_PER_STATEMENT)));
    }
    return statements;
  };

  return {
    async findAccessByUserId(userId) {
      const found = await db
        .select({ member: restaurantMembers, role: roles })
        .from(restaurantMembers)
        .innerJoin(roles, eq(roles.id, restaurantMembers.roleId))
        .where(eq(restaurantMembers.userId, userId))
        .get();
      if (!found) return null;
      const [stored, locales] = await Promise.all([
        db
          .select({ permission: rolePermissions.permission })
          .from(rolePermissions)
          .where(eq(rolePermissions.roleId, found.role.id))
          .all(),
        listAccessibleLocales(found.member.id, found.member.accountId, found.member.allLocales),
      ]);
      return { ...found, permissions: stored.map((row) => row.permission), locales };
    },

    listAccessibleLocales,

    async list(accountId, filter) {
      const conditions: SQL[] = [eq(restaurantMembers.accountId, accountId), eq(restaurantMembers.isSupport, false)];
      if (filter.courier !== undefined) conditions.push(eq(restaurantMembers.isCourier, filter.courier));
      if (filter.active !== undefined) conditions.push(eq(restaurantMembers.active, filter.active));
      if (filter.restaurantId !== undefined) conditions.push(hasAccessToRestaurant(filter.restaurantId));
      const where = and(...conditions);

      const [rows, counted] = await Promise.all([
        selectBase()
          .where(where)
          .orderBy(
            desc(restaurantMembers.isOwner),
            asc(sql`lower(${restaurantMembers.firstName})`),
            asc(sql`lower(${restaurantMembers.lastName})`),
            asc(restaurantMembers.id),
          )
          .limit(filter.limit)
          .offset((filter.page - 1) * filter.limit)
          .all(),
        db.select({ total: sql<number>`count(*)` }).from(restaurantMembers).where(where).get(),
      ]);
      return { records: await attachRestaurantIds(rows), total: counted?.total ?? 0 };
    },

    async listCourierOptions(restaurantId) {
      return db
        .select({
          memberId: restaurantMembers.id,
          firstName: restaurantMembers.firstName,
          lastName: restaurantMembers.lastName,
          active: restaurantMembers.active,
        })
        .from(restaurantMembers)
        .innerJoin(restaurants, and(eq(restaurants.id, restaurantId), eq(restaurants.accountId, restaurantMembers.accountId)))
        .where(and(eq(restaurantMembers.isCourier, true), eq(restaurantMembers.isSupport, false), hasAccessToRestaurant(restaurantId)))
        .orderBy(
          asc(sql`lower(${restaurantMembers.firstName})`),
          asc(sql`lower(${restaurantMembers.lastName})`),
          asc(restaurantMembers.id),
        )
        .all();
    },

    find,

    findInRestaurant,

    async insert(row, restaurantIds) {
      const links = row.allLocales ? [] : restaurantIds;
      const statements: BatchStatement[] = [db.insert(restaurantMembers).values(row), ...localeLinkStatements(row.id, links)];
      await translatingUniqueViolations(() => db.batch(statements as [BatchStatement, ...BatchStatement[]]));
      const inserted = await find(row.accountId, row.id);
      if (!inserted) throw new Error("Member disappeared right after insert");
      return inserted;
    },

    async update(accountId, id, changes, restaurantIds, updatedAt) {
      const current = await find(accountId, id);
      if (!current) return null;
      const statements: BatchStatement[] = [
        db
          .update(restaurantMembers)
          .set({ ...changes, updatedAt })
          .where(and(eq(restaurantMembers.accountId, accountId), eq(restaurantMembers.id, id))),
      ];
      if (restaurantIds !== undefined) {
        statements.push(db.delete(memberRestaurants).where(eq(memberRestaurants.memberId, id)));
        statements.push(...localeLinkStatements(id, restaurantIds));
      }
      await db.batch(statements as [BatchStatement, ...BatchStatement[]]);
      return find(accountId, id);
    },

    async countActive(accountId) {
      const row = await db
        .select({ total: sql<number>`count(*)` })
        .from(restaurantMembers)
        .where(and(eq(restaurantMembers.accountId, accountId), eq(restaurantMembers.active, true), eq(restaurantMembers.isSupport, false)))
        .get();
      return row?.total ?? 0;
    },

    async delete(accountId, id) {
      const deleted = await db
        .delete(restaurantMembers)
        .where(and(eq(restaurantMembers.accountId, accountId), eq(restaurantMembers.id, id)))
        .returning({ id: restaurantMembers.id })
        .get();
      return deleted !== undefined;
    },
  };
}
