import { useState } from "react";
import { formatArs, planName, type BillingSummary } from "@menucito/shared";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { useCancelChange, useCancelSubscription, useConfirmChange, useKeepPlan } from "@/lib/billing";
import { billingDateAr } from "./ChangePlanDialog";

const dateAr = (iso: string) =>
  new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "numeric", month: "long", year: "numeric" }).format(
    new Date(iso),
  );

const PAYMENT_STATUS: Record<string, string> = {
  approved: "Aprobado",
  rejected: "Rechazado",
  pending: "Pendiente",
  in_process: "En proceso",
  refunded: "Devuelto",
  cancelled: "Cancelado",
  charged_back: "Contracargo",
};

/** The account's Mercado Pago subscription: state, next charge, rejected-charge warning and cancellation. */
export function SubscriptionPanel({ summary }: { summary: BillingSummary }) {
  const cancel = useCancelSubscription();
  const keep = useKeepPlan();
  const confirmChange = useConfirmChange();
  const cancelChange = useCancelChange();
  const [confirming, setConfirming] = useState(false);
  const sub = summary.subscription;
  if (!sub) return null;

  const cycleLabel = sub.cycle === "annual" ? "anual" : "mensual";
  const name = `Plan ${planName(sub.plan)} ${cycleLabel}`;

  let detail: string;
  if (sub.status === "pending") detail = "Estamos esperando la confirmación de Mercado Pago. Puede tardar unos minutos.";
  else if (sub.status === "cancelled")
    detail = sub.paidUntil ? `Cancelaste la renovación. Tu plan sigue activo hasta el ${dateAr(sub.paidUntil)}.` : "Suscripción cancelada.";
  else if (sub.status === "paused") detail = "La suscripción está pausada en Mercado Pago.";
  else detail = sub.paidUntil ? `Próximo cobro: ${dateAr(sub.paidUntil)}.` : "Esperando el primer cobro.";

  return (
    <section aria-labelledby="subscription-title" className="flex flex-col gap-4 rounded-2xl border border-line bg-white p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="subscription-title" className="m-0 font-display text-xl font-bold">
            Tu suscripción
          </h2>
          <p className="m-0 text-[15px]">
            <strong>{name}</strong>
            {/* With a scheduled downgrade the amount is already the next plan's: the notice below says it. */}
            {!sub.nextPlan && ` · ${formatArs(sub.amountCents)} ${sub.cycle === "annual" ? "por año" : "por mes"}`}
          </p>
          <p className="m-0 text-sm text-muted">{detail}</p>
        </div>
        {(sub.status === "authorized" || sub.status === "paused" || sub.status === "pending") && (
          <Button variant="outline" onClick={() => setConfirming(true)}>
            {sub.status === "pending" ? "Descartar" : "Cancelar renovación"}
          </Button>
        )}
      </div>

      {sub.nextPlan && sub.paidUntil && sub.status !== "cancelled" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-primary-soft px-4 py-3 text-sm">
          <p className="m-0">
            El {billingDateAr(sub.paidUntil)} pasás a <strong>{planName(sub.nextPlan)}</strong> y empezás a pagar {formatArs(sub.amountCents)}{" "}
            {sub.cycle === "annual" ? "por año" : "por mes"}.
          </p>
          <Button variant="outline" disabled={keep.isPending} loading={keep.isPending} onClick={() => keep.mutate()}>
            {keep.isPending ? "Un momento…" : `Seguir en ${planName(sub.plan)}`}
          </Button>
        </div>
      )}

      {summary.pendingChange && (
        <div className="flex flex-col gap-3 rounded-lg bg-primary-soft px-4 py-3 text-sm">
          <p className="m-0">
            Falta pagar <strong>{formatArs(summary.pendingChange.amountCents)}</strong> para pasar a {planName(summary.pendingChange.plan)}.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => window.location.assign(summary.pendingChange!.initPoint)}>Pagar</Button>
            <Button variant="outline" disabled={confirmChange.isPending} loading={confirmChange.isPending} onClick={() => confirmChange.mutate()}>
              {confirmChange.isPending ? "Buscando tu pago…" : "Ya pagué"}
            </Button>
            <Button variant="outline" disabled={cancelChange.isPending} loading={cancelChange.isPending} onClick={() => cancelChange.mutate()}>
              Descartar
            </Button>
          </div>
          {confirmChange.isSuccess && confirmChange.data.pendingChange && (
            <p role="status" className="m-0 text-muted">
              Todavía no vemos tu pago. Si ya pagaste, esperá un minuto y tocá de nuevo "Ya pagué".
            </p>
          )}
        </div>
      )}

      {sub.lastPaymentRejected && sub.status !== "cancelled" && (
        <p role="alert" className="m-0 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">
          Mercado Pago no pudo cobrar tu plan y lo va a reintentar. Revisá tu medio de pago en Mercado Pago para no perder las funciones del
          plan.
        </p>
      )}

      {summary.payments.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-sm font-bold">Pagos</h3>
          <ul className="m-0 flex list-none flex-col divide-y divide-line p-0 text-sm">
            {summary.payments.map((payment) => (
              <li key={payment.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span>{dateAr(payment.paidAt)}</span>
                <span className="tabular-nums">{formatArs(payment.amountCents)}</span>
                <span className={payment.status === "approved" ? "text-success" : payment.status === "rejected" ? "text-danger" : "text-muted"}>
                  {PAYMENT_STATUS[payment.status] ?? payment.status}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {confirming && (
        <ConfirmDialog
          title={sub.status === "pending" ? "¿Descartar la suscripción?" : "¿Cancelar la renovación?"}
          confirmLabel={sub.status === "pending" ? "Descartar" : "Cancelar renovación"}
          danger
          pending={cancel.isPending}
          error={cancel.isError ? cancel.error.message : null}
          onCancel={() => setConfirming(false)}
          onConfirm={() => cancel.mutate(undefined, { onSuccess: () => setConfirming(false) })}
        >
          {sub.status === "pending"
            ? "Se descarta el pago que dejaste sin terminar. Podés empezar uno nuevo cuando quieras."
            : sub.paidUntil
              ? `No se te va a cobrar más. Seguís con el ${name} hasta el ${dateAr(sub.paidUntil)} y después tu cuenta pasa al plan Gratis, sin perder datos.`
              : "No se te va a cobrar más y tu cuenta sigue en el plan actual."}
        </ConfirmDialog>
      )}
    </section>
  );
}
