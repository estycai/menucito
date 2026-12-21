import { useState } from "react";
import {
  billingDaysLeft,
  formatDayMonthAr,
  localDateKey,
  planName,
  shouldShowExpiryPopupToday,
} from "@menucito/shared";
import { Modal } from "@/components/Modal";
import { Button } from "@/components/ui/button";
import { SALES_WHATSAPP } from "@/lib/config";
import { useMyRestaurant } from "@/lib/restaurant";

const storageKey = (accountRestaurantId: string) => `menucito:planExpiryDismissed:${accountRestaurantId}`;

function readDismissed(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeDismissed(key: string, dateKey: string) {
  try {
    window.localStorage.setItem(key, dateKey);
  } catch {
    // Ignore storage errors in private browsing.
  }
}

/**
 * Daily popup shown to the real owner (never in support mode) during the last 3 days before a
 * manual plan expires (spec 27). Dismissing stores today's Buenos Aires date in localStorage.
 */
export function PlanExpiryPopup() {
  const { data: restaurant } = useMyRestaurant();
  const [dismissedToday, setDismissedToday] = useState(false);

  if (!restaurant?.planExpiry || dismissedToday) return null;

  const key = storageKey(restaurant.id);
  const now = new Date();
  const shouldShow = shouldShowExpiryPopupToday({
    paidUntil: restaurant.planExpiry.paidUntil,
    now,
    dismissedDateKey: readDismissed(key),
    isOwner: restaurant.isOwner,
    isSupport: Boolean(restaurant.support),
  });
  if (!shouldShow) return null;

  const daysLeft = billingDaysLeft(new Date(restaurant.planExpiry.paidUntil), now);
  const ddmm = formatDayMonthAr(restaurant.planExpiry.paidUntil);
  const name = planName(restaurant.account.plan);
  const title =
    daysLeft === 1 ? `Tu plan ${name} vence mañana` : `Tu plan ${name} vence en ${daysLeft} días`;

  const whatsappHref = SALES_WHATSAPP
    ? `https://wa.me/${SALES_WHATSAPP}?text=${encodeURIComponent(`Hola, quiero renovar el plan de ${restaurant.name}`)}`
    : null;

  function dismiss() {
    writeDismissed(key, localDateKey(Date.now()));
    setDismissedToday(true);
  }

  return (
    <Modal onClose={dismiss} title={title} size="sm">
      <div className="flex flex-col gap-5">
        <p className="m-0 text-sm leading-relaxed text-muted">
          El {ddmm} pasás a Gratis. No se borra nada, pero se ocultan las funciones {name}. Escribinos para renovarlo.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={dismiss}>
            Entendido
          </Button>
          {whatsappHref && (
            <Button
              onClick={() => {
                window.open(whatsappHref, "_blank", "noopener,noreferrer");
                dismiss();
              }}
            >
              Escribir por WhatsApp
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
