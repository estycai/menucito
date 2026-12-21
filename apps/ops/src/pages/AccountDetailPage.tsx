import { useState } from "react";
import { Link, useParams } from "react-router";
import {
  formatArs,
  formatFullDateAr,
  MANUAL_PAYMENT_METHOD_LABELS,
  planName,
  type AccountBillingSource,
} from "@menucito/shared";
import { MarkPaidModal } from "@/components/MarkPaidModal";
import { SupportSessionsList } from "@/components/SupportSessionsList";
import { useAccountDetail, useEnterSupport } from "@/lib/api";

const BILLING_LABELS: Record<AccountBillingSource, string> = {
  mp: "Mercado Pago",
  manual: "Pago manual",
  none: "Sin cobro activo",
};

export function AccountDetailPage() {
  const { id = "" } = useParams();
  const { data: account, isPending, isError, error } = useAccountDetail(id);
  const enterSupport = useEnterSupport();
  const [markPaidOpen, setMarkPaidOpen] = useState(false);

  if (isPending) return <p className="m-0 text-sm text-muted">Cargando cuenta…</p>;
  if (isError || !account) {
    return (
      <div className="flex flex-col gap-3">
        <Link to="/" className="text-sm font-bold text-link">
          ← Volver a Clientes
        </Link>
        <p role="alert" className="m-0 text-sm text-danger">
          {error?.message ?? "Cuenta no encontrada"}
        </p>
      </div>
    );
  }

  function handleEnterSupport(restaurantId: string) {
    enterSupport.mutate(restaurantId, {
      onSuccess: ({ enterUrl }) => {
        window.open(enterUrl, "_blank", "noopener,noreferrer");
      },
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link to="/" className="text-xs font-bold uppercase tracking-wide text-link hover:underline">
            ← Clientes
          </Link>
          <h1 className="m-0 mt-1 font-display text-2xl font-extrabold text-ink sm:text-3xl">{account.name}</h1>
          <p className="m-0 mt-1 text-sm text-muted">
            {account.ownerName} · <span className="font-mono">{account.ownerEmail}</span> · alta{" "}
            {formatFullDateAr(account.createdAt)}
          </p>
        </div>
        <Link
          to={`/auditoria?accountId=${encodeURIComponent(account.id)}`}
          className="rounded-md border border-line bg-white px-3.5 py-2 text-xs font-bold text-ink hover:bg-bg"
        >
          Ver auditoría
        </Link>
      </div>

      {/* Plan & Billing card */}
      <section className="flex flex-col gap-4 rounded-2xl border border-line bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-primary-soft px-3 py-1 text-xs font-extrabold text-primary">
                Plan {planName(account.plan)}
              </span>
              {account.extraLocales > 0 && (
                <span className="rounded-full bg-tab px-2.5 py-0.5 font-mono text-xs font-bold text-ink">
                  +{account.extraLocales} {account.extraLocales === 1 ? "local extra" : "locales extra"}
                </span>
              )}
              <span className="text-xs font-semibold text-muted">{BILLING_LABELS[account.billingSource]}</span>
            </div>
            <p className="m-0 text-sm text-muted">
              Cupo de locales: <strong className="font-mono text-ink">{account.maxLocales ?? "ilimitados"}</strong>
              {account.manualPaidUntil && (
                <>
                  {" "}
                  · Pago manual hasta{" "}
                  <strong className="font-mono text-ink">{formatFullDateAr(account.manualPaidUntil)}</strong>
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMarkPaidOpen(true)}
            className="cursor-pointer rounded-md bg-primary px-4 py-2 text-sm font-bold text-white transition hover:opacity-95"
          >
            Marcar como pagado
          </button>
        </div>

        {account.expiringSoon && account.manualPaidUntil && (
          <div className="rounded-lg border border-warning/30 bg-[#F4DE6E]/55 px-4 py-2.5 text-sm font-semibold text-[#121528]">
            El plan manual vence el {formatFullDateAr(account.manualPaidUntil)} (en ≤ 7 días).
          </div>
        )}

        {account.mpSubscription && (
          <div className="rounded-lg border border-line bg-bg px-4 py-3 text-xs text-muted">
            <strong className="text-ink">Mercado Pago:</strong> estado{" "}
            <span className="font-mono font-bold text-ink">{account.mpSubscription.status}</span> · plan{" "}
            {planName(account.mpSubscription.plan)} ({account.mpSubscription.cycle})
            {account.mpSubscription.paidUntil && ` · hasta ${formatFullDateAr(account.mpSubscription.paidUntil)}`}
          </div>
        )}
      </section>

      {/* Active support sessions */}
      {account.supportSessions.length > 0 && (
        <section className="flex flex-col gap-3 rounded-2xl border border-[#121528]/25 bg-[#F4DE6E]/25 p-5">
          <h2 className="m-0 font-display text-lg font-extrabold text-ink">Sesión de soporte activa</h2>
          <SupportSessionsList sessions={account.supportSessions} />
        </section>
      )}

      {/* Locales */}
      <section className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-5">
        <div className="flex items-center justify-between">
          <h2 className="m-0 font-display text-lg font-extrabold text-ink">
            Locales ({account.locales.length})
          </h2>
        </div>
        {enterSupport.isError && (
          <p role="alert" className="m-0 text-sm text-danger">
            {enterSupport.error.message}
          </p>
        )}
        <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
          {account.locales.map((locale) => (
            <li key={locale.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
              <div className="flex flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-ink">{locale.name}</span>
                  {locale.paused ? (
                    <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-bold text-warning">
                      Pausado
                    </span>
                  ) : (
                    <span className="rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-bold text-success">
                      Activo
                    </span>
                  )}
                </div>
                <span className="font-mono text-xs text-muted">
                  /{locale.slug} · {locale.productsCount} {locale.productsCount === 1 ? "producto" : "productos"}
                </span>
              </div>
              <button
                type="button"
                disabled={enterSupport.isPending}
                onClick={() => handleEnterSupport(locale.id)}
                className="cursor-pointer rounded-md border border-[#121528] bg-[#121528] px-3.5 py-1.5 text-xs font-bold text-white transition hover:opacity-90 disabled:opacity-50"
              >
                Entrar como soporte
              </button>
            </li>
          ))}
        </ul>
      </section>

      {/* Manual payments history */}
      <section className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-5">
        <h2 className="m-0 font-display text-lg font-extrabold text-ink">Pagos manuales</h2>
        {account.manualPayments.length === 0 ? (
          <p className="m-0 text-sm text-muted">Todavía no hay pagos manuales registrados para esta cuenta.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line text-xs uppercase tracking-wide text-muted">
                  <th className="py-2 pr-4 font-bold">Fecha</th>
                  <th className="py-2 pr-4 font-bold">Plan</th>
                  <th className="py-2 pr-4 font-bold">Vigencia</th>
                  <th className="py-2 pr-4 font-bold">Método</th>
                  <th className="py-2 pr-4 font-bold">Monto</th>
                  <th className="py-2 pr-4 font-bold">Nota</th>
                  <th className="py-2 font-bold">Operador</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {account.manualPayments.map((pay) => (
                  <tr key={pay.id}>
                    <td className="py-2.5 pr-4 font-mono text-xs text-muted">{formatFullDateAr(pay.createdAt)}</td>
                    <td className="py-2.5 pr-4 font-semibold">
                      {planName(pay.plan)}
                      {pay.extraLocales > 0 && ` + ${pay.extraLocales} ext`}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs">
                      {formatFullDateAr(pay.periodStart)} → {formatFullDateAr(pay.paidUntil)}
                    </td>
                    <td className="py-2.5 pr-4 text-xs">{MANUAL_PAYMENT_METHOD_LABELS[pay.method]}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs">
                      {pay.amountCents !== null ? formatArs(pay.amountCents) : "—"}
                    </td>
                    <td className="py-2.5 pr-4 text-xs text-muted">{pay.note ?? "—"}</td>
                    <td className="py-2.5 font-mono text-xs text-muted">{pay.createdByEmail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {markPaidOpen && <MarkPaidModal account={account} onClose={() => setMarkPaidOpen(false)} />}
    </div>
  );
}
