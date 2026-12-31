import { formatLocalTime, whatsappManualUrl, type PendingNotice } from "@menucito/shared";
import { useAccess } from "@/lib/access";
import { planHas } from "@/lib/plans";
import { useMyRestaurant } from "@/lib/restaurant";
import { useMarkNoticeOpened } from "@/lib/whatsapp";
import { cn } from "@/lib/utils";

/** The notice failed and nobody has opened WhatsApp with it yet: the order asks for attention. */
export function needsNotice(notice: PendingNotice | null): boolean {
  return notice?.status === "failed" && notice.openedAt === null;
}

/**
 * "Avisar" (spec 29a): opens WhatsApp with the text of the order's current status, which a person sends.
 * A plain link, so no browser blocks it. Afterwards it says when it was opened, never "Enviado": the panel
 * cannot know. Renders nothing for a member who may not change statuses or a plan without WhatsApp.
 */
export function NotifyButton({
  order,
  notice,
  className,
}: {
  order: { id: string; number: number; customerPhone: string };
  notice: PendingNotice | null;
  className?: string;
}) {
  const { can } = useAccess();
  const { data: restaurant } = useMyRestaurant();
  const markOpened = useMarkNoticeOpened(order.id);
  if (!notice || !order.customerPhone || !can("orders.status")) return null;
  if (!planHas(restaurant?.account.plan ?? "", "customers")) return null;

  const openedLabel = notice.openedAt === null ? null : `WhatsApp abierto ${formatLocalTime(notice.openedAt)}`;
  return (
    <a
      href={whatsappManualUrl(order.customerPhone, notice.body)}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => markOpened.mutate()}
      aria-label={
        openedLabel
          ? `${openedLabel}. Volver a abrir el aviso del pedido #${order.number}`
          : `Avisar por WhatsApp del pedido #${order.number}`
      }
      className={cn(
        "inline-flex min-h-11 items-center justify-center rounded-xl border px-3 py-1.5 text-center font-bold no-underline transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
        openedLabel
          ? "border-line bg-white text-xs text-muted hover:text-ink"
          : "border-primary bg-primary-soft text-sm text-primary hover:bg-primary hover:text-white",
        className,
      )}
    >
      {openedLabel ?? "Avisar"}
    </a>
  );
}
