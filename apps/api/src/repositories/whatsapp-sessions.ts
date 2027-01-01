import { and, eq, gte, ne, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { WhatsappQrSessionStatus } from "@menucito/shared";
import { restaurants, whatsappConnections, whatsappSessions, type WhatsappSessionRow } from "../db/schema";

/** WhatsApp numbers linked by QR (spec 29a), one per local. */

export interface SessionFields {
  serverId: string;
  phone: string | null;
  status: WhatsappQrSessionStatus;
  statusDetail: string | null;
  autoSend: boolean;
  connectedAt: Date | null;
}

export interface WhatsappSessionsRepository {
  find(restaurantId: string): Promise<WhatsappSessionRow | null>;
  /** Creates the row of a local that is linking; `false` when it already had one. */
  create(restaurantId: string, serverId: string, autoSend: boolean, at: Date): Promise<boolean>;
  /** With `localWhatsapp`, also sets the local's WhatsApp in the same batch. */
  update(
    restaurantId: string,
    fields: Partial<SessionFields> & { updatedAt: Date },
    localWhatsapp?: string | null,
  ): Promise<void>;
  delete(restaurantId: string): Promise<void>;
  /** Sessions of each server; the ones that never linked count only while they are recent. */
  countByServer(linkingSince: Date): Promise<Map<string, number>>;
  /** Whether another local has that number linked by QR. */
  linkedElsewhere(restaurantId: string, phone: string): Promise<boolean>;
  /** Whether another local has that number connected, by QR or by Meta. */
  phoneInUseElsewhere(restaurantId: string, phone: string): Promise<boolean>;
}

export function createWhatsappSessionsRepository(d1: D1Database): WhatsappSessionsRepository {
  const db = drizzle(d1);

  async function linkedElsewhere(restaurantId: string, phone: string): Promise<boolean> {
    const row = await db
      .select({ id: whatsappSessions.restaurantId })
      .from(whatsappSessions)
      .where(
        and(
          eq(whatsappSessions.phone, phone),
          eq(whatsappSessions.status, "connected"),
          ne(whatsappSessions.restaurantId, restaurantId),
        ),
      )
      .get();
    return row !== undefined;
  }

  return {
    linkedElsewhere,

    async find(restaurantId) {
      return (await db.select().from(whatsappSessions).where(eq(whatsappSessions.restaurantId, restaurantId)).get()) ?? null;
    },

    async create(restaurantId, serverId, autoSend, at) {
      const created = await db
        .insert(whatsappSessions)
        .values({ restaurantId, serverId, status: "linking", autoSend, updatedAt: at })
        .onConflictDoNothing()
        .returning({ id: whatsappSessions.restaurantId });
      return created.length > 0;
    },

    async update(restaurantId, fields, localWhatsapp) {
      const update = db.update(whatsappSessions).set(fields).where(eq(whatsappSessions.restaurantId, restaurantId));
      if (!localWhatsapp) {
        await update;
        return;
      }
      await db.batch([
        update,
        db
          .update(restaurants)
          .set({ whatsapp: localWhatsapp, updatedAt: fields.updatedAt })
          .where(eq(restaurants.id, restaurantId)),
      ]);
    },

    async delete(restaurantId) {
      await db.delete(whatsappSessions).where(eq(whatsappSessions.restaurantId, restaurantId));
    },

    async countByServer(linkingSince) {
      const rows = await db
        .select({ serverId: whatsappSessions.serverId, count: sql<number>`count(*)` })
        .from(whatsappSessions)
        .where(or(ne(whatsappSessions.status, "linking"), gte(whatsappSessions.updatedAt, linkingSince)))
        .groupBy(whatsappSessions.serverId)
        .all();
      return new Map(rows.map(({ serverId, count }) => [serverId, Number(count)]));
    },

    async phoneInUseElsewhere(restaurantId, phone) {
      const [byQr, byMeta] = await Promise.all([
        linkedElsewhere(restaurantId, phone),
        db
          .select({ id: whatsappConnections.restaurantId })
          .from(whatsappConnections)
          .where(
            and(
              eq(whatsappConnections.displayPhone, phone),
              eq(whatsappConnections.status, "connected"),
              ne(whatsappConnections.restaurantId, restaurantId),
            ),
          )
          .get(),
      ]);
      return byQr || byMeta !== undefined;
    },
  };
}
