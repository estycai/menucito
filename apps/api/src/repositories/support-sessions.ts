import { and, asc, desc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  restaurantMembers,
  restaurants,
  roles,
  session,
  supportSessions,
  user,
  type MemberRow,
  type NewSupportSessionRow,
  type SupportSessionRow,
} from "../db/schema";

export interface SupportSessionListRecord {
  session: SupportSessionRow;
  restaurantName: string;
  accountName: string;
}

export interface SupportSessionsRepository {
  insert(row: NewSupportSessionRow): Promise<void>;
  findById(id: string): Promise<SupportSessionRow | null>;
  findByGrantHash(grantTokenHash: string): Promise<SupportSessionRow | null>;
  findActiveBySessionId(sessionId: string, now: Date): Promise<SupportSessionRow | null>;
  /** Atomically claims a grant token by attaching the Better Auth session id and expiry. */
  claimGrant(id: string, sessionId: string, expiresAt: Date): Promise<boolean>;
  /** Revokes a support session and deletes its Better Auth session row in one batch. */
  revoke(id: string, sessionId: string | null, revokedAt: Date): Promise<void>;
  listActive(now: Date, accountId?: string): Promise<SupportSessionListRecord[]>;
  /** Finds the hidden support member for `accountId`, or `null` if not yet created. */
  findSupportMember(accountId: string): Promise<MemberRow | null>;
  /** Creates the hidden support user + member for `accountId` in one batch. */
  createSupportMember(input: {
    userId: string;
    memberId: string;
    accountId: string;
    roleId: string;
    email: string;
    now: Date;
  }): Promise<MemberRow>;
  /** Finds the system (owner) role id of an account so the hidden support member satisfies the FK. */
  findSystemRoleId(accountId: string): Promise<string | null>;
  /** Looks up restaurant basic info (id, accountId, name). */
  findRestaurant(restaurantId: string): Promise<{ id: string; accountId: string; name: string } | null>;
}

export function createSupportSessionsRepository(d1: D1Database): SupportSessionsRepository {
  const db = drizzle(d1);

  return {
    async insert(row) {
      await db.insert(supportSessions).values(row);
    },

    async findById(id) {
      return (await db.select().from(supportSessions).where(eq(supportSessions.id, id)).get()) ?? null;
    },

    async findByGrantHash(grantTokenHash) {
      return (
        (await db.select().from(supportSessions).where(eq(supportSessions.grantTokenHash, grantTokenHash)).get()) ?? null
      );
    },

    async findActiveBySessionId(sessionId, now) {
      return (
        (await db
          .select()
          .from(supportSessions)
          .where(
            and(
              eq(supportSessions.sessionId, sessionId),
              isNull(supportSessions.revokedAt),
              gt(supportSessions.expiresAt, now),
            ),
          )
          .get()) ?? null
      );
    },

    async claimGrant(id, sessionId, expiresAt) {
      const updated = await db
        .update(supportSessions)
        .set({ sessionId, expiresAt })
        .where(and(eq(supportSessions.id, id), isNull(supportSessions.sessionId), isNull(supportSessions.revokedAt)))
        .returning({ id: supportSessions.id })
        .get();
      return Boolean(updated);
    },

    async revoke(id, sessionId, revokedAt) {
      if (sessionId) {
        await db.batch([
          db.update(supportSessions).set({ revokedAt }).where(eq(supportSessions.id, id)),
          db.delete(session).where(eq(session.id, sessionId)),
        ]);
      } else {
        await db.update(supportSessions).set({ revokedAt }).where(eq(supportSessions.id, id));
      }
    },

    async listActive(now, accountId) {
      const conditions = [
        isNotNull(supportSessions.sessionId),
        isNull(supportSessions.revokedAt),
        gt(supportSessions.expiresAt, now),
      ];
      if (accountId) conditions.push(eq(supportSessions.accountId, accountId));

      const rows = await db
        .select({
          session: supportSessions,
          restaurantName: restaurants.name,
        })
        .from(supportSessions)
        .innerJoin(restaurants, eq(restaurants.id, supportSessions.restaurantId))
        .where(and(...conditions))
        .orderBy(desc(supportSessions.createdAt))
        .all();

      const accountNames = new Map<string, string>();
      if (rows.length > 0) {
        const allLocales = await db
          .select({ accountId: restaurants.accountId, name: restaurants.name })
          .from(restaurants)
          .orderBy(asc(restaurants.createdAt), asc(restaurants.id))
          .all();
        for (const loc of allLocales) {
          if (!accountNames.has(loc.accountId)) accountNames.set(loc.accountId, loc.name);
        }
      }

      return rows.map((r) => ({
        session: r.session,
        restaurantName: r.restaurantName,
        accountName: accountNames.get(r.session.accountId) ?? r.restaurantName,
      }));
    },

    async findSupportMember(accountId) {
      return (
        (await db
          .select()
          .from(restaurantMembers)
          .where(and(eq(restaurantMembers.accountId, accountId), eq(restaurantMembers.isSupport, true)))
          .get()) ?? null
      );
    },

    async createSupportMember(input) {
      const memberRow: typeof restaurantMembers.$inferInsert = {
        id: input.memberId,
        accountId: input.accountId,
        userId: input.userId,
        roleId: input.roleId,
        firstName: "Soporte",
        lastName: "Sale Comanda",
        phone: null,
        isOwner: false,
        isCourier: false,
        isSupport: true,
        allLocales: true,
        active: true,
        planPausedAt: null,
        createdAt: input.now,
        updatedAt: input.now,
      };
      await db.batch([
        db.insert(user).values({
          id: input.userId,
          name: "Soporte Sale Comanda",
          email: input.email,
          emailVerified: true,
          image: null,
          createdAt: input.now,
          updatedAt: input.now,
        }),
        db.insert(restaurantMembers).values(memberRow),
      ]);
      const created = await db.select().from(restaurantMembers).where(eq(restaurantMembers.id, input.memberId)).get();
      return created!;
    },

    async findSystemRoleId(accountId) {
      const row = await db
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.accountId, accountId), eq(roles.isSystem, true)))
        .get();
      return row?.id ?? null;
    },

    async findRestaurant(restaurantId) {
      return (
        (await db
          .select({ id: restaurants.id, accountId: restaurants.accountId, name: restaurants.name })
          .from(restaurants)
          .where(eq(restaurants.id, restaurantId))
          .get()) ?? null
      );
    },
  };
}
