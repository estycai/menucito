import type { PermissionKey } from "./permissions";

/** The bell of the admin (spec 29a): WhatsApp problems of the active locale that someone has to look at. */

export const NOTIFICATION_TYPES = ["whatsapp_disconnected", "order_notice_failed"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Who sees each type: the people who can fix it. */
export const NOTIFICATION_PERMISSIONS: Readonly<Record<NotificationType, PermissionKey>> = {
  whatsapp_disconnected: "integrations.edit",
  order_notice_failed: "orders.status",
};

export const NOTIFICATION_RETENTION_DAYS = 30;

export interface AdminNotification {
  id: string;
  type: NotificationType;
  /** Only `order_notice_failed`. */
  orderId: string | null;
  orderNumber: number | null;
  createdAt: number;
  /** When the problem went away (reconnected, sent, or handled by hand); `null` while it is open. */
  resolvedAt: number | null;
}

/** `GET /api/notifications` and `POST /api/notifications/read`. */
export interface NotificationsResponse {
  notifications: AdminNotification[];
  /** Open notifications created since this user last opened the bell. */
  unread: number;
}

export function notificationText({ type, orderNumber }: Pick<AdminNotification, "type" | "orderNumber">): string {
  if (type === "whatsapp_disconnected") return "WhatsApp se desconectó";
  return `No se pudo enviar el aviso del pedido #${orderNumber ?? ""}`;
}
