import { formatLocalTime, whatsappManualUrl, type PendingNotice } from "@menucito/shared";
import { ActionsMenu } from "@/components/users/ActionsMenu";
import { useAccess } from "@/lib/access";
import { planHas } from "@/lib/plans";
import { useMyRestaurant } from "@/lib/restaurant";
import { useMarkNoticeOpened } from "@/lib/whatsapp";
import { cn } from "@/lib/utils";

/** The notice failed and nobody has opened WhatsApp with it yet: the order asks for attention. */
export function needsNotice(notice: PendingNotice | null): boolean {
  return notice?.status === "failed" && notice.openedAt === null;
}

interface NotifyProps {
  order: { id: string; number: number; customerPhone: string };
  notice: PendingNotice | null;
}

/** Whether this member can send the notice by hand: there is one waiting, the permission and the plan. */
export function useCanNotify(order: { customerPhone: string }, notice: PendingNotice | null): boolean {
  const { can } = useAccess();
  const { data: restaurant } = useMyRestaurant();
  return Boolean(notice && order.customerPhone) && can("orders.status") && planHas(restaurant?.account.plan ?? "", "customers");
}

const openedText = (notice: PendingNotice) =>
  notice.openedAt === null ? null : `WhatsApp abierto ${formatLocalTime(notice.openedAt)}`;

/** Three dots of an order in a list, with "Avisar por WhatsApp": notices go out by themselves, this is the exception. */
export function NotifyMenu({ order, notice }: NotifyProps) {
  const canNotify = useCanNotify(order, notice);
  const markOpened = useMarkNoticeOpened(order.id);
  if (!canNotify || !notice) return null;
  const opened = openedText(notice);
  return (
    <ActionsMenu
      label={`Acciones del pedido #${order.number}`}
      items={[
        {
          label: opened ? `${opened} · Abrir de nuevo` : "Avisar por WhatsApp",
          href: whatsappManualUrl(order.customerPhone, notice.body),
          onSelect: () => markOpened.mutate(),
        },
      ]}
    />
  );
}

/**
 * "Avisar" of the order detail (spec 29a): opens WhatsApp with the text of the order's current status, which a person sends.
 * A plain link, so no browser blocks it. Afterwards it says when it was opened, never "Enviado": the panel
 * cannot know. Renders nothing for a member who may not change statuses or a plan without WhatsApp.
 */
export function NotifyButton({ order, notice }: NotifyProps) {
  const canNotify = useCanNotify(order, notice);
  const markOpened = useMarkNoticeOpened(order.id);
  if (!canNotify || !notice) return null;

  const openedLabel = openedText(notice);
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
      )}
    >
      {openedLabel ?? "Avisar"}
    </a>
  );
}
