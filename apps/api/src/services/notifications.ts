import {
  NOTIFICATION_PERMISSIONS,
  NOTIFICATION_RETENTION_DAYS,
  NOTIFICATION_TYPES,
  hasPermission,
  type NotificationType,
  type NotificationsResponse,
  type OrderMessageTargetStatus,
} from "@menucito/shared";
import type { MemberContext } from "../env";
import { createNotificationsRepository, type NotificationsRepository } from "../repositories/notifications";

const LIST_LIMIT = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The types a member may see; an inactive member or role sees none. */
function visibleTypes(member: MemberContext): NotificationType[] {
  return NOTIFICATION_TYPES.filter((type) => hasPermission(member, NOTIFICATION_PERMISSIONS[type]));
}

/** The bell (spec 29a): the WhatsApp code opens and resolves notifications, the admin reads them. */
export function createNotificationsService(
  repo: NotificationsRepository,
  now: () => Date = () => new Date(),
  generateId: () => string = () => crypto.randomUUID(),
) {
  async function list(member: MemberContext): Promise<NotificationsResponse> {
    const types = visibleTypes(member);
    if (types.length === 0) return { notifications: [], unread: 0 };
    const [notifications, unread] = await Promise.all([
      repo.list(member.restaurantId, types, LIST_LIMIT),
      repo.countUnread(member.restaurantId, member.userId, types),
    ]);
    return { notifications, unread };
  }

  return {
    list,

    /** The user opened the bell: everything so far counts as seen. */
    async markRead(member: MemberContext): Promise<NotificationsResponse> {
      await repo.markRead(member.restaurantId, member.userId, now());
      return list(member);
    },

    /** WhatsApp stopped working by itself; a deliberate disconnect must not call this. */
    whatsappDisconnected: (restaurantId: string) => repo.openDisconnected(generateId(), restaurantId, now()),

    whatsappRestored: (restaurantId: string) => repo.resolveDisconnected(restaurantId, now()),

    orderNoticeFailed: (restaurantId: string, orderId: string, targetStatus: OrderMessageTargetStatus) =>
      repo.openOrderNotice(generateId(), restaurantId, orderId, targetStatus, now()),

    /** Sent, handled by hand, or the order moved on. */
    orderNoticeSettled: (restaurantId: string, orderId: string) => repo.resolveOrderNotice(restaurantId, orderId, now()),

    /** Daily cron. Returns how many were deleted. */
    deleteOld: () => repo.deleteCreatedBefore(new Date(now().getTime() - NOTIFICATION_RETENTION_DAYS * DAY_MS)),
  };
}

export type NotificationsService = ReturnType<typeof createNotificationsService>;

export const notificationsServiceFor = (db: D1Database): NotificationsService =>
  createNotificationsService(createNotificationsRepository(db));
