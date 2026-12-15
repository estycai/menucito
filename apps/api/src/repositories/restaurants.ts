import { asc, and, eq, inArray, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { OWNER_ROLE_NAME, type LocaleSummary, type PlanId } from "@menucito/shared";
import {
  ownerAccounts,
  restaurantAppearance,
  restaurantMembers,
  restaurantPaymentMethods,
  restaurantSettings,
  restaurants,
  roles,
  session,
  user,
  localePaused,
  type AppearanceRow,
  type NewRestaurantRow,
  type OwnerAccountRow,
  type RestaurantRow,
} from "../db/schema";
import { UniqueViolationError, translatingUniqueViolations } from "./errors";

export { UniqueViolationError };

/** Appearance fields to write; `undefined` leaves a field untouched, `null` clears a color. */
export interface AppearanceChanges {
  description?: string;
  bgColor?: string | null;
  primaryColor?: string | null;
}

/**
 * Reads and writes restaurants merged with their `owner_accounts` (`plan`, `status`) and
 * `restaurant_appearance` rows into one `RestaurantRow`, so callers never see where a field lives.
 */
export interface RestaurantsRepository {
  findAccountById(accountId: string): Promise<OwnerAccountRow | null>;
  findAccountByOwnerUserId(ownerUserId: string): Promise<OwnerAccountRow | null>;
  /** All locales of an account (paused ones included) ordered by creation date, then id. */
  listByAccount(accountId: string): Promise<LocaleSummary[]>;
  /** Locales of the account that count against the plan cap: the paused ones do not. */
  countByAccount(accountId: string): Promise<number>;
  findById(id: string): Promise<RestaurantRow | null>;
  /** Whether the user is already a member (owner or staff) of some account. */
  isMember(userId: string): Promise<boolean>;
  findBySlug(slug: string): Promise<RestaurantRow | null>;
  /**
   * Onboarding insert: creates the `owner_accounts` row, first restaurant, system "Dueño" role,
   * owner member (`all_locales = true`), appearance, settings and default payment methods in one D1 batch.
   * Throws `UniqueViolationError` on duplicated `slug` or `owner_user_id`.
   */
  insertFirst(ownerUserId: string, row: NewRestaurantRow): Promise<RestaurantRow>;
  /**
   * Inserts an additional locale into an existing `owner_accounts` with its appearance, settings
   * and default payment methods in one D1 batch. Throws `UniqueViolationError` on duplicated `slug`.
   */
  insertAdditional(row: NewRestaurantRow): Promise<RestaurantRow>;
  /** Sets (or clears, with `null`) the logo of the restaurant `id`. Returns the updated row, or `null` if missing. */
  updateLogoUrl(id: string, logoUrl: string | null, updatedAt: Date): Promise<RestaurantRow | null>;
  /** Sets (or clears, with `null`) the cover of the restaurant `id`. Returns the updated row, or `null` if missing. */
  updateCoverUrl(id: string, coverUrl: string | null, updatedAt: Date): Promise<RestaurantRow | null>;
  /** Writes the given appearance fields of the restaurant `id`. Returns the updated row, or `null` if missing. */
  updateAppearance(id: string, changes: AppearanceChanges, updatedAt: Date): Promise<RestaurantRow | null>;
  /**
   * Sets the plan of the account `accountId`, pauses the locales in `pause` and resumes the ones in `resume`,
   * deactivates the members in `pauseMembers` (deleting their sessions) and reactivates the ones in
   * `resumeMembers`, in one D1 batch, and returns the updated active restaurant `restaurantId`.
   */
  updatePlan(
    accountId: string,
    restaurantId: string,
    plan: PlanId,
    updatedAt: Date,
    changes: PlanChanges,
  ): Promise<RestaurantRow | null>;
  /** Members of the account for the plan's member cap, oldest first. */
  listMembersForPlan(accountId: string): Promise<PlanMember[]>;
  /** Adds one contracted extra locale to the account (spec 25). */
  incrementExtraLocales(accountId: string, updatedAt: Date): Promise<void>;
}

export interface PlanChanges {
  pause: readonly string[];
  resume: readonly string[];
  /** Members to deactivate because the plan's member cap went down (spec 25). */
  pauseMembers?: readonly { id: string; userId: string }[];
  /** Members a plan downgrade had deactivated that the new plan has room for again. */
  resumeMembers?: readonly string[];
}

export interface PlanMember {
  id: string;
  userId: string;
  isOwner: boolean;
  active: boolean;
  planPausedAt: Date | null;
  createdAt: Date;
}

export function createRestaurantsRepository(d1: D1Database): RestaurantsRepository {
  const db = drizzle(d1);

  const selectMerged = () =>
    db
      .select({ restaurant: restaurants, account: ownerAccounts, appearance: restaurantAppearance })
      .from(restaurants)
      .innerJoin(ownerAccounts, eq(ownerAccounts.id, restaurants.accountId))
      .innerJoin(restaurantAppearance, eq(restaurantAppearance.restaurantId, restaurants.id));

  function merge(
    restaurant: typeof restaurants.$inferSelect,
    account: OwnerAccountRow,
    appearance: AppearanceRow,
  ): RestaurantRow {
    return {
      ...restaurant,
      plan: account.plan,
      status: account.status,
      logoUrl: appearance.logoUrl,
      coverUrl: appearance.coverUrl,
      description: appearance.description,
      bgColor: appearance.bgColor,
      primaryColor: appearance.primaryColor,
      updatedAt: new Date(
        Math.max(restaurant.updatedAt.getTime(), account.updatedAt.getTime(), appearance.updatedAt.getTime()),
      ),
    };
  }

  /** Name of the owner for the member row: first word is the first name, the rest the last name. */
  async function ownerNameParts(ownerUserId: string): Promise<{ firstName: string; lastName: string }> {
    const found = await db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, ownerUserId)).get();
    const fullName = (found?.name.trim() || found?.email) ?? "";
    const space = fullName.indexOf(" ");
    return space === -1
      ? { firstName: fullName, lastName: "" }
      : { firstName: fullName.slice(0, space), lastName: fullName.slice(space + 1).trim() };
  }

  async function findById(id: string): Promise<RestaurantRow | null> {
    const found = await selectMerged().where(eq(restaurants.id, id)).get();
    return found ? merge(found.restaurant, found.account, found.appearance) : null;
  }

  /** Applies `changes` to the appearance row of `id`; `null` when the restaurant has none. */
  async function writeAppearance(
    id: string,
    changes: Partial<Omit<AppearanceRow, "restaurantId" | "updatedAt">>,
    updatedAt: Date,
  ): Promise<RestaurantRow | null> {
    const written = await db
      .update(restaurantAppearance)
      .set({ ...changes, updatedAt })
      .where(eq(restaurantAppearance.restaurantId, id))
      .returning({ restaurantId: restaurantAppearance.restaurantId })
      .get();
    return written ? findById(id) : null;
  }

  const localeChildStatements = (row: NewRestaurantRow) => [
    db.insert(restaurantAppearance).values({ restaurantId: row.id, updatedAt: row.updatedAt }),
    db.insert(restaurantSettings).values({ restaurantId: row.id, updatedAt: row.updatedAt }),
    db.insert(restaurantPaymentMethods).values({
      restaurantId: row.id,
      method: "cash",
      enabled: true,
      alias: null,
      holderName: null,
    }),
    db.insert(restaurantPaymentMethods).values({
      restaurantId: row.id,
      method: "transfer",
      enabled: false,
      alias: null,
      holderName: null,
    }),
  ] as const;

  return {
    async listMembersForPlan(accountId) {
      return db
        .select({
          id: restaurantMembers.id,
          userId: restaurantMembers.userId,
          isOwner: restaurantMembers.isOwner,
          active: restaurantMembers.active,
          planPausedAt: restaurantMembers.planPausedAt,
          createdAt: restaurantMembers.createdAt,
        })
        .from(restaurantMembers)
        .where(eq(restaurantMembers.accountId, accountId))
        .orderBy(asc(restaurantMembers.createdAt), asc(restaurantMembers.id))
        .all();
    },

    async incrementExtraLocales(accountId, updatedAt) {
      await db
        .update(ownerAccounts)
        .set({ extraLocales: sql`${ownerAccounts.extraLocales} + 1`, updatedAt })
        .where(eq(ownerAccounts.id, accountId));
    },

    async findAccountById(accountId) {
      const found = await db.select().from(ownerAccounts).where(eq(ownerAccounts.id, accountId)).get();
      return found ?? null;
    },

    async findAccountByOwnerUserId(ownerUserId) {
      const found = await db.select().from(ownerAccounts).where(eq(ownerAccounts.ownerUserId, ownerUserId)).get();
      return found ?? null;
    },

    async listByAccount(accountId) {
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
    },

    async countByAccount(accountId) {
      const row = await db
        .select({ count: sql<number>`count(*)` })
        .from(restaurants)
        .where(and(eq(restaurants.accountId, accountId), isNull(restaurants.pausedAt)))
        .get();
      return Number(row?.count ?? 0);
    },

    findById,

    async isMember(userId) {
      const found = await db
        .select({ id: restaurantMembers.id })
        .from(restaurantMembers)
        .where(eq(restaurantMembers.userId, userId))
        .get();
      return found !== undefined;
    },

    async findBySlug(slug) {
      const found = await selectMerged().where(eq(restaurants.slug, slug)).get();
      return found ? merge(found.restaurant, found.account, found.appearance) : null;
    },

    async insertFirst(ownerUserId, row) {
      const owner = await ownerNameParts(ownerUserId);
      const roleId = crypto.randomUUID();
      await translatingUniqueViolations(() =>
        db.batch([
          db.insert(ownerAccounts).values({
            id: row.accountId,
            ownerUserId,
            plan: "free",
            status: "trial",
            maxLocalesOverride: null,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          }),
          db.insert(restaurants).values(row),
          db.insert(roles).values({
            id: roleId,
            accountId: row.accountId,
            name: OWNER_ROLE_NAME,
            isSystem: true,
            active: true,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          }),
          db.insert(restaurantMembers).values({
            id: crypto.randomUUID(),
            accountId: row.accountId,
            userId: ownerUserId,
            roleId,
            firstName: owner.firstName,
            lastName: owner.lastName,
            isOwner: true,
            allLocales: true,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          }),
          ...localeChildStatements(row),
        ]),
      );
      const inserted = await findById(row.id);
      if (!inserted) throw new Error("Restaurant disappeared right after insert");
      return inserted;
    },

    async insertAdditional(row) {
      await translatingUniqueViolations(() =>
        db.batch([db.insert(restaurants).values(row), ...localeChildStatements(row)]),
      );
      const inserted = await findById(row.id);
      if (!inserted) throw new Error("Restaurant disappeared right after insert");
      return inserted;
    },

    updateLogoUrl(id, logoUrl, updatedAt) {
      return writeAppearance(id, { logoUrl }, updatedAt);
    },

    updateCoverUrl(id, coverUrl, updatedAt) {
      return writeAppearance(id, { coverUrl }, updatedAt);
    },

    updateAppearance(id, changes, updatedAt) {
      return writeAppearance(id, changes, updatedAt);
    },

    async updatePlan(accountId, restaurantId, plan, updatedAt, changes) {
      const statements = [
        db.update(ownerAccounts).set({ plan, updatedAt }).where(eq(ownerAccounts.id, accountId)),
        ...(changes.pause.length > 0
          ? [db.update(restaurants).set({ pausedAt: updatedAt }).where(inArray(restaurants.id, [...changes.pause]))]
          : []),
        ...(changes.resume.length > 0
          ? [db.update(restaurants).set({ pausedAt: null }).where(inArray(restaurants.id, [...changes.resume]))]
          : []),
        ...(changes.pauseMembers?.length
          ? [
              db
                .update(restaurantMembers)
                .set({ active: false, planPausedAt: updatedAt, updatedAt })
                .where(
                  and(
                    eq(restaurantMembers.accountId, accountId),
                    inArray(
                      restaurantMembers.id,
                      changes.pauseMembers.map((member) => member.id),
                    ),
                  ),
                ),
              // Deactivating deletes the sessions (existing rule): access stops now.
              db.delete(session).where(
                inArray(
                  session.userId,
                  changes.pauseMembers.map((member) => member.userId),
                ),
              ),
            ]
          : []),
        ...(changes.resumeMembers?.length
          ? [
              db
                .update(restaurantMembers)
                .set({ active: true, planPausedAt: null, updatedAt })
                .where(and(eq(restaurantMembers.accountId, accountId), inArray(restaurantMembers.id, [...changes.resumeMembers]))),
            ]
          : []),
      ];
      const [written] = await db.batch(statements as [(typeof statements)[number], ...(typeof statements)[number][]]);
      return written.meta.changes > 0 ? findById(restaurantId) : null;
    },
  };
}
