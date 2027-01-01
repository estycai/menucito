import {
  FULFILLMENT_LABELS,
  PAYMENT_LABELS,
  PAYMENT_STATUS_LABELS,
  formatArs,
  formatLocalTime,
  type OrderSummary,
} from "@menucito/shared";
import { OrderStatusBadge } from "@/components/orders/OrderStatusBadge";
import { OrderSourceBadge } from "@/components/orders/OrderSourceBadge";
import { NotifyMenu, needsNotice, useCanNotify } from "@/components/orders/NotifyButton";
import { Badge } from "@/components/ui/badge";
import { courierName } from "@/lib/couriers";
import { cn } from "@/lib/utils";

/** Frame of a card: the button that opens the order and, over its corner, the three dots. Amber while a failed notice waits. */
export function orderCardClass(notice: OrderSummary["pendingNotice"]): string {
  return cn(
    "relative flex flex-col rounded-xl border border-line bg-white shadow-sm transition hover:border-primary/50",
    needsNotice(notice) && "border-warning!",
  );
}

/** The part of a card that opens the order. */
export const ORDER_CARD_BUTTON_CLASS =
  "flex min-h-[44px] w-full cursor-pointer flex-col gap-2 rounded-xl p-4 text-left focus-visible:outline-2 focus-visible:outline-primary";

/** Three dots of a card: a sibling of the button, because a menu cannot live inside it. */
export function OrderCardNotify({ order }: { order: OrderSummary }) {
  return (
    <div className="absolute top-1 right-0">
      <NotifyMenu order={order} notice={order.pendingNotice} />
    </div>
  );
}

/** Order card of the mobile history list: it mixes statuses, so it shows the colored status. */
export function OrderCard({ order, onClick }: { order: OrderSummary; onClick: () => void }) {
  return (
    <div className={orderCardClass(order.pendingNotice)}>
      <button type="button" onClick={onClick} className={ORDER_CARD_BUTTON_CLASS}>
        <OrderCardContent order={order} showStatus />
      </button>
      <OrderCardNotify order={order} />
    </div>
  );
}

/** `showStatus` is for lists that mix statuses (history); on the board the column already says it. */
export function OrderCardContent({ order, showStatus = false }: { order: OrderSummary; showStatus?: boolean }) {
  const hasMenu = useCanNotify(order, order.pendingNotice);
  return (
    <>
      <div className={cn("flex items-center justify-between gap-2", hasMenu && "pr-8")}>
        <span className="font-extrabold text-ink">#{order.number}</span>
        <span className="flex items-center gap-2">
          {showStatus && <OrderStatusBadge status={order.status} />}
          <span className="text-xs text-muted">{formatLocalTime(order.createdAt)}</span>
        </span>
      </div>

      {/* Name and badges on separate rows: on a narrow board column the badges would squeeze the name to nothing. */}
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-sm font-semibold text-ink">{order.customerName}</span>
        {order.notes && <OrderNoteIcon notes={order.notes} />}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <OrderSourceBadge source={order.source} />
        <Badge tone="subtle">{FULFILLMENT_LABELS[order.fulfillment]}</Badge>
        {order.deliveryFeePending && <Badge tone="warning">Envío a confirmar · dirección manual</Badge>}
        {needsNotice(order.pendingNotice) && <Badge tone="warning">⚠ Aviso no enviado</Badge>}
      </div>

      {order.courier && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-muted">Repartidor</span>
          <span className="truncate font-bold text-ink">{courierName(order.courier)}</span>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 border-t border-line/60 pt-2 text-xs">
        <span className="text-muted">
          {PAYMENT_LABELS[order.paymentMethod]} ·{" "}
          <strong className={order.paymentStatus === "paid" ? "text-success" : "text-ink"}>
            {PAYMENT_STATUS_LABELS[order.paymentStatus]}
          </strong>
        </span>
        <span className="font-extrabold text-ink">{formatArs(order.totalCents)}</span>
      </div>
    </>
  );
}

/** The order has a comment: the card shows a note icon with the text as its title. */
function OrderNoteIcon({ notes }: { notes: string }) {
  return (
    <span title={notes} aria-label={`Comentario: ${notes}`} className="shrink-0 text-muted">
      <svg
        aria-hidden="true"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M4 4h16v12H8l-4 4V4Z" />
      </svg>
    </span>
  );
}
