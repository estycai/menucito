import { toast } from "sonner";
import type { OrderStatus, WhatsappNotification, WhatsappNotificationList } from "@menucito/shared";
import { api } from "./restaurant";
import { raiseToasts } from "./toast-layer";

/** "Enviando mensaje…" → "Enviado" toast of the WhatsApp notice that follows a status change. */

const POLL_MS = 600;
/** The API writes the notice right after answering the status change; past this many polls there is none. */
const MAX_MISSING_POLLS = 6;
const MAX_POLLS = 30;
const RESULT_TOAST_MS = 4000;

const toastId = (orderId: string) => `whatsapp-notice-${orderId}`;

export function showSendingToast(orderId: string, description?: string): void {
  raiseToasts();
  toast.loading("Enviando mensaje…", { id: toastId(orderId), description });
}

/** Turns the "Enviando" toast into its result. `null`, skipped or manual notices just close it. */
export function showNoticeResult(orderId: string, notice: WhatsappNotification | null): void {
  const id = toastId(orderId);
  switch (notice?.status) {
    case "sent":
    case "delivered":
    case "read":
      toast.success("Enviado", {
        id,
        duration: RESULT_TOAST_MS,
        classNames: { icon: "text-success!", title: "text-success! font-bold!" },
      });
      return;
    case "failed":
      toast.error("No se pudo enviar el mensaje", {
        id,
        duration: RESULT_TOAST_MS * 2,
        description: notice.errorMessage ?? undefined,
        classNames: { icon: "text-danger!", title: "text-danger! font-bold!" },
      });
      return;
    default:
      toast.dismiss(id);
  }
}

/** Polls until the notice of `targetStatus` leaves `sending`; `null` when it never shows up or takes too long. */
export async function waitForNotice(
  load: () => Promise<WhatsappNotification[]>,
  targetStatus: OrderStatus,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<WhatsappNotification | null> {
  let missing = 0;
  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    await sleep(POLL_MS);
    // A failed read counts as "not there yet": the notice itself does not depend on it.
    const notices = await load().catch(() => []);
    const notice = notices.find((item) => item.targetStatus === targetStatus);
    if (notice && notice.status !== "sending") return notice;
    if (!notice) {
      missing += 1;
      if (missing >= MAX_MISSING_POLLS) return null;
    }
  }
  return null;
}

/** Follows the notice of a status change that has just been saved. */
export async function trackNotice(
  order: { id: string; number: number; customerName: string },
  targetStatus: OrderStatus,
): Promise<void> {
  showSendingToast(order.id, `Pedido #${order.number} · ${order.customerName}`);
  const notice = await waitForNotice(
    async () => (await api<WhatsappNotificationList>(`/api/orders/${order.id}/notifications`)).notifications,
    targetStatus,
  );
  showNoticeResult(order.id, notice);
}
