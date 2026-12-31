import { and, count, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { AdminNotification, NotificationType, OrderMessageTargetStatus } from "@menucito/shared";
import { notificationReads, notifications, orders } from "../db/schema";

/**
 * The bell of the admin (spec 29a). A partial unique index allows one open notification per type and
 * order, so opening the same problem twice does nothing.
 */
export interface NotificationsRepository {
  openDisconnected(id: string, restaurantId: string, at: Date): Promise<void>;
  /** Does nothing when the order already moved past `targetStatus`: that notice is no longer offered. */
  openOrderNotice(
    id: string,
    restaurantId: string,
    orderId: string,
    targetStatus: OrderMessageTargetStatus,
    at: Date,
  ): Promise<void>;
  resolveDisconnected(restaurantId: string, at: Date): Promise<void>;
  resolveOrderNotice(restaurantId: string, orderId: string, at: Date): Promise<void>;
  /** Newest first. */
  list(restaurantId: string, types: readonly NotificationType[], limit: number): Promise<AdminNotification[]>;
  countUnread(restaurantId: string, userId: string, types: readonly NotificationType[]): Promise<number>;
  markRead(restaurantId: string, userId: string, at: Date): Promise<void>;
  deleteCreatedBefore(date: Date): Promise<number>;
}

export function createNotificationsRepository(d1: D1Database): NotificationsRepository {
  const db = drizzle(d1);

  return {
    async openDisconnected(id, restaurantId, at) {
      await db
        .insert(notifications)
        .values({ id, restaurantId, type: "whatsapp_disconnected", orderId: null, createdAt: at })
        .onConflictDoNothing();
    },

    async openOrderNotice(id, restaurantId, orderId, targetStatus, at) {
      await d1
        .prepare(
          `INSERT INTO notifications (id, restaurant_id, type, order_id, created_at)
           SELECT ?, restaurant_id, 'order_notice_failed', id, ? FROM orders
            WHERE id = ? AND restaurant_id = ? AND status = ?
           ON CONFLICT DO NOTHING`,
        )
        .bind(id, at.getTime(), orderId, restaurantId, targetStatus)
        .run();
    },

    async resolveDisconnected(restaurantId, at) {
      await db
        .update(notifications)
        .set({ resolvedAt: at })
        .where(
          and(
            eq(notifications.restaurantId, restaurantId),
            eq(notifications.type, "whatsapp_disconnected"),
            isNull(notifications.resolvedAt),
          ),
        );
    },

    async resolveOrderNotice(restaurantId, orderId, at) {
      await db
        .update(notifications)
        .set({ resolvedAt: at })
        .where(
          and(
            eq(notifications.restaurantId, restaurantId),
            eq(notifications.type, "order_notice_failed"),
            eq(notifications.orderId, orderId),
            isNull(notifications.resolvedAt),
          ),
        );
    },

    async list(restaurantId, types, limit) {
      const rows = await db
        .select({ notification: notifications, orderNumber: orders.number })
        .from(notifications)
        .leftJoin(orders, eq(orders.id, notifications.orderId))
        .where(and(eq(notifications.restaurantId, restaurantId), inArray(notifications.type, [...types])))
        .orderBy(desc(notifications.createdAt))
        .limit(limit)
        .all();
      return rows.map(({ notification, orderNumber }) => ({
        id: notification.id,
        type: notification.type as NotificationType,
        orderId: notification.orderId,
        orderNumber,
        createdAt: notification.createdAt.getTime(),
        resolvedAt: notification.resolvedAt?.getTime() ?? null,
      }));
    },

    async countUnread(restaurantId, userId, types) {
      const read = await db
        .select({ lastOpenedAt: notificationReads.lastOpenedAt })
        .from(notificationReads)
        .where(and(eq(notificationReads.restaurantId, restaurantId), eq(notificationReads.userId, userId)))
        .get();
      const row = await db
        .select({ total: count() })
        .from(notifications)
        .where(
          and(
            eq(notifications.restaurantId, restaurantId),
            inArray(notifications.type, [...types]),
            isNull(notifications.resolvedAt),
            read ? gt(notifications.createdAt, read.lastOpenedAt) : undefined,
          ),
        )
        .get();
      return row?.total ?? 0;
    },

    async markRead(restaurantId, userId, at) {
      await db
        .insert(notificationReads)
        .values({ restaurantId, userId, lastOpenedAt: at })
        .onConflictDoUpdate({
          target: [notificationReads.restaurantId, notificationReads.userId],
          set: { lastOpenedAt: at },
        });
    },

    async deleteCreatedBefore(date) {
      const deleted = await db.delete(notifications).where(lt(notifications.createdAt, date)).run();
      return deleted.meta.changes;
    },
  };
}
