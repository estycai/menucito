import { PLAN_LIMITS, formatArs, planName, type BillingChangeQuote, type PaidPlanId } from "@menucito/shared";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Modal } from "@/components/Modal";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { useChangePlanBilling, useChangeQuote } from "@/lib/billing";

/** "15 de enero", with the year only when it is not this year. */
export function billingDateAr(iso: string): string {
  const date = new Date(iso);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    day: "numeric",
    month: "long",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(date);
}

const perCycle = (quote: BillingChangeQuote) => (quote.cycle === "annual" ? "por año" : "por mes");
const days = (n: number) => (n === 1 ? "el día que queda" : `los ${n} días que quedan`);

interface ChangePlanDialogProps {
  plan: PaidPlanId;
  /** Active locales of the account, to warn that some get paused on a downgrade. */
  usedLocales: number;
  onClose: () => void;
}

/**
 * Change of plan without cancelling (change 26), spelled out in numbers: what is paid today, why, and what
 * is paid from the next charge on.
 */
export function ChangePlanDialog({ plan, usedLocales, onClose }: ChangePlanDialogProps) {
  const quote = useChangeQuote(plan);
  const change = useChangePlanBilling();
  const title = `Pasar a ${planName(plan)}`;

  if (!quote.data) {
    return (
      <Modal title={title} size="sm" onClose={onClose}>
        {quote.isError ? (
          <p className="m-0 text-[15px]">{quote.error.message || "No pudimos calcular el cambio. Probá de nuevo."}</p>
        ) : (
          <SkeletonRegion label="Calculando el cambio" className="flex flex-col gap-3">
            <Skeleton className="h-6 w-1/2" />
            <Skeleton />
            <Skeleton className="w-4/5" />
          </SkeletonRegion>
        )}
      </Modal>
    );
  }

  const q = quote.data;
  const from = planName(q.fromPlan);
  const to = planName(q.plan);
  const date = billingDateAr(q.nextChargeDate);
  const next = `${formatArs(q.nextChargeCents)} ${perCycle(q)}`;
  const error = change.isError ? change.error.message || "No pudimos hacer el cambio. Probá de nuevo." : null;
  const confirm = () => change.mutate(plan, { onSuccess: (result) => result.kind !== "payment" && onClose() });

  if (q.kind === "downgrade") {
    const included = PLAN_LIMITS[q.plan].maxLocales;
    return (
      <ConfirmDialog title={title} confirmLabel={`Pasar a ${to} el ${date}`} pending={change.isPending} error={error} onConfirm={confirm} onCancel={onClose}>
        <div className="flex flex-col gap-3">
          <p className="m-0 font-bold">Hoy no pagás nada y no te devolvemos lo que ya pagaste.</p>
          <p className="m-0">
            Seguís con {from} hasta el {date}. Ese día pasás a {to} y pagás {next}.
          </p>
          {usedLocales > included && (
            <p className="m-0 text-muted">
              {to} incluye {included} {included === 1 ? "local" : "locales"}: ese día tus otros locales quedan pausados. No se borra nada.
            </p>
          )}
        </div>
      </ConfirmDialog>
    );
  }

  if (q.payNowCents === 0) {
    return (
      <ConfirmDialog title={title} confirmLabel={title} pending={change.isPending} error={error} onConfirm={confirm} onCancel={onClose}>
        <div className="flex flex-col gap-3">
          <p className="m-0 font-bold">Hoy no pagás nada: falta muy poco para tu próximo cobro.</p>
          <p className="m-0">{to} se activa ahora.</p>
          <p className="m-0">
            Desde el {date} pagás {next}, con el mismo medio de pago.
          </p>
        </div>
      </ConfirmDialog>
    );
  }

  const payNow = formatArs(q.payNowCents);
  return (
    <ConfirmDialog
      title={title}
      confirmLabel={`Pagar ${payNow} con Mercado Pago`}
      pending={change.isPending}
      error={error}
      onConfirm={confirm}
      onCancel={onClose}
    >
      <div className="flex flex-col gap-3">
        <p className="m-0 text-lg">
          Hoy pagás <strong>{payNow}</strong>.
        </p>
        <p className="m-0">
          Es la diferencia entre {from} y {to} por {days(q.daysLeft)} hasta tu próximo cobro ({date}).
        </p>
        <p className="m-0">
          Desde el {date} pagás {next}, con el mismo medio de pago. No tenés que hacer nada más.
        </p>
        <p className="m-0 text-muted">{to} se activa apenas Mercado Pago confirme el pago.</p>
      </div>
    </ConfirmDialog>
  );
}
