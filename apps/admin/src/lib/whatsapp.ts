import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  resolveOrderMessage,
  type OrderMessageTargetStatus,
  type OrderStatus,
  type OrderSummary,
  type WhatsappConnectInput,
  type WhatsappIntegration,
  type WhatsappNoticeConfig,
  type WhatsappNotification,
  type WhatsappNotificationList,
} from "@menucito/shared";
import { NOTIFICATIONS_KEY } from "./notifications";
import { ORDERS_POLL_MS } from "./orders";
import { RESTAURANT_KEY, api } from "./restaurant";
import { showNoticeResult, showSendingToast } from "./whatsapp-toast";

/**
 * WhatsApp integration and notices (changes 17b and 29a): the hooks that talk to the API and the pure rule
 * of which status changes send a notice by themselves.
 */

export const WHATSAPP_KEY = ["integrations", "whatsapp"] as const;
export const WHATSAPP_NOTICE_CONFIG_KEY = ["whatsapp", "notice-config"] as const;
export const ORDER_NOTIFICATIONS_KEY = (orderId: string) => ["order-notifications", orderId] as const;

export function useWhatsappIntegration(enabled = true) {
  return useQuery({
    queryKey: WHATSAPP_KEY,
    queryFn: () => api<WhatsappIntegration>("/api/integrations/whatsapp"),
    enabled,
    staleTime: 30_000,
  });
}

/** Connection, switch and messages: what tells whether a status change sends its notice by itself. */
export function useWhatsappNoticeConfig(enabled = true) {
  return useQuery({
    queryKey: WHATSAPP_NOTICE_CONFIG_KEY,
    queryFn: () => api<WhatsappNoticeConfig>("/api/orders/whatsapp-config"),
    enabled,
    staleTime: 60_000,
    // The orders screen stays open all day and shows when WhatsApp stops working.
    refetchInterval: 60_000,
  });
}

export function useConnectWhatsapp() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: WhatsappConnectInput) =>
      api<{ connection: WhatsappIntegration["connection"] }>("/api/integrations/whatsapp/connect", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: WHATSAPP_KEY });
      void queryClient.invalidateQueries({ queryKey: WHATSAPP_NOTICE_CONFIG_KEY });
      void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
      // Connecting an Argentine number also makes it the local's WhatsApp.
      void queryClient.invalidateQueries({ queryKey: RESTAURANT_KEY });
    },
  });
}

/** "Usar WhatsApp Business": the connected number becomes the local's WhatsApp. */
export function useUseWhatsappAsLocal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<WhatsappIntegration>("/api/integrations/whatsapp/use-as-local", { method: "POST", body: "{}" }),
    onSuccess: (saved) => {
      queryClient.setQueryData(WHATSAPP_KEY, saved);
      void queryClient.invalidateQueries({ queryKey: RESTAURANT_KEY });
    },
  });
}

export function useSetWhatsappAutoSend() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (autoSend: boolean) =>
      api<WhatsappIntegration>("/api/integrations/whatsapp", {
        method: "PATCH",
        body: JSON.stringify({ autoSend }),
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(WHATSAPP_KEY, saved);
      void queryClient.invalidateQueries({ queryKey: WHATSAPP_NOTICE_CONFIG_KEY });
      void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
    },
  });
}

export function useDisconnectWhatsapp() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<WhatsappIntegration>("/api/integrations/whatsapp", { method: "DELETE" }),
    onSuccess: (saved) => {
      queryClient.setQueryData(WHATSAPP_KEY, saved);
      void queryClient.invalidateQueries({ queryKey: WHATSAPP_NOTICE_CONFIG_KEY });
      void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
    },
  });
}

export function useOrderNotifications(orderId: string | null, enabled = true) {
  return useQuery({
    queryKey: ORDER_NOTIFICATIONS_KEY(orderId ?? ""),
    queryFn: () => api<WhatsappNotificationList>(`/api/orders/${orderId}/notifications`),
    enabled: Boolean(orderId) && enabled,
    // The notice is decided after the status change answers (`waitUntil`) and Meta's statuses arrive
    // later by webhook, so the open detail keeps polling like the board.
    refetchInterval: ORDERS_POLL_MS,
  });
}

export function useRetryNotification(orderId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (notificationId: string) =>
      api<WhatsappNotification>(`/api/orders/${orderId}/notifications/${notificationId}/retry`, { method: "POST" }),
    onMutate: () => showSendingToast(orderId),
    onSuccess: (notification) => showNoticeResult(orderId, notification),
    onError: () => showNoticeResult(orderId, null),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ORDER_NOTIFICATIONS_KEY(orderId) });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
    },
  });
}

/** "Avisar" opened WhatsApp with the text of the order's current status. */
export function useMarkNoticeOpened(orderId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<WhatsappNotification>(`/api/orders/${orderId}/notifications/open`, { method: "POST" }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ORDER_NOTIFICATIONS_KEY(orderId) });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
    },
  });
}

type NoticeDecisionOrder = Pick<OrderSummary, "fulfillment" | "whatsappOptIn" | "whatsappWindowOpen">;

/**
 * Whether the API sends the notice by itself: connected, automatic notices on, the customer allowed them, the
 * 24-hour window is open (only through Meta) and the status has a message.
 */
export function sendsAutomaticNotice(
  order: NoticeDecisionOrder,
  targetStatus: OrderStatus,
  config: WhatsappNoticeConfig | null | undefined,
): boolean {
  if (!config?.available || !config.connected || !config.autoSend) return false;
  if (!order.whatsappOptIn || (config.needsRecentMessage && !order.whatsappWindowOpen)) return false;
  return resolveOrderMessage(config.templates, order.fulfillment, targetStatus as OrderMessageTargetStatus) !== null;
}

/** Reserves a window synchronously, inside the user's gesture, so a blocked popup is detectable. */
export function reserveWhatsappWindow(): Window | null {
  return typeof window === "undefined" ? null : window.open("", "_blank");
}

/** Navigates the reserved window; `false` when the browser blocked it. */
export function navigateWhatsappWindow(popup: Window | null, url: string): boolean {
  if (!popup) return false;
  popup.opener = null;
  popup.location.href = url;
  return true;
}
