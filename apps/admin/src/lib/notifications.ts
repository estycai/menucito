import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  NOTIFICATION_PERMISSIONS,
  NOTIFICATION_TYPES,
  type AdminNotification,
  type NotificationsResponse,
} from "@menucito/shared";
import type { AccessApi } from "./access";
import type { OrdersNavigationState } from "./new-orders";
import { api } from "./restaurant";

/** The bell (spec 29a). */

export const NOTIFICATIONS_KEY = ["notifications"] as const;
const NOTIFICATIONS_POLL_MS = 60_000;

/** Only members who can fix some of the problems have a bell. */
export function canSeeBell({ can }: Pick<AccessApi, "can">): boolean {
  return NOTIFICATION_TYPES.some((type) => can(NOTIFICATION_PERMISSIONS[type]));
}

/** Where a notification takes the user. */
export function notificationTarget({ type, orderId }: Pick<AdminNotification, "type" | "orderId">): {
  to: string;
  state?: OrdersNavigationState;
} {
  if (type === "whatsapp_disconnected" || !orderId) return { to: "/integraciones" };
  return { to: "/pedidos", state: { showActiveOrders: true, openOrderId: orderId } };
}

/** The number on the bell: nothing at zero, capped so it fits. */
export function unreadBadge(unread: number): string | null {
  if (unread <= 0) return null;
  return unread > 9 ? "9+" : String(unread);
}

/** Polls once a minute, only while the tab is visible. */
export function useNotifications(enabled: boolean) {
  return useQuery({
    queryKey: NOTIFICATIONS_KEY,
    queryFn: () => api<NotificationsResponse>("/api/notifications"),
    enabled,
    refetchInterval: NOTIFICATIONS_POLL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
  });
}

export function useMarkNotificationsRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<NotificationsResponse>("/api/notifications/read", { method: "POST" }),
    onSuccess: (saved) => queryClient.setQueryData(NOTIFICATIONS_KEY, saved),
  });
}
