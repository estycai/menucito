import { useState } from "react";
import {
  computeManualPaidUntil,
  EXTRA_LOCAL_PRICE,
  formatArs,
  formatFullDateAr,
  localDateKey,
  MANUAL_PAYMENT_METHOD_LABELS,
  MANUAL_PAYMENT_METHODS,
  PAID_PLAN_IDS,
  PLAN_NAMES,
  PLAN_PRICES,
  planLimitsFor,
  SUPERADMIN_MESSAGES,
  type ManualPaymentMethod,
  type ManualPaymentPeriod,
  type PaidPlanId,
  type SuperadminAccountDetail,
} from "@menucito/shared";
import { useCreateManualPayment } from "@/lib/api";

export function MarkPaidModal({
  account,
  onClose,
}: {
  account: SuperadminAccountDetail;
  onClose: () => void;
}) {
  const [plan, setPlan] = useState<PaidPlanId>(account.plan === "pro" ? "pro" : "basic");
  const [extraLocales, setExtraLocales] = useState<number>(account.plan === "pro" ? account.extraLocales : 0);
  const [periodKind, setPeriodKind] = useState<ManualPaymentPeriod["kind"]>("month");
  const [untilDate, setUntilDate] = useState<string>(() => localDateKey(Date.now() + 30 * 24 * 60 * 60 * 1000));
  const [method, setMethod] = useState<ManualPaymentMethod>("transfer");
  const [amountPesos, setAmountPesos] = useState<string>("");
  const [note, setNote] = useState<string>("");

  const createPayment = useCreateManualPayment(account.id);
  const allowsExtras = planLimitsFor(plan).extraLocales;
  const effectiveExtras = allowsExtras ? extraLocales : 0;
  const mpOpen = Boolean(account.mpSubscription?.isOpen);

  const period: ManualPaymentPeriod =
    periodKind === "until" ? { kind: "until", date: untilDate } : { kind: periodKind };

  const preview = computeManualPaidUntil({
    currentPaidUntil: account.manualPaidUntil ? new Date(account.manualPaidUntil) : null,
    now: new Date(),
    period,
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsedPesos = amountPesos.trim() === "" ? null : Number(amountPesos.replace(/[^\d]/g, ""));
    const amountCents = parsedPesos !== null && Number.isFinite(parsedPesos) ? parsedPesos * 100 : null;
    createPayment.mutate(
      {
        plan,
        extraLocales: effectiveExtras,
        period,
        method,
        amountCents,
        note: note.trim() || null,
      },
      { onSuccess: onClose },
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="mark-paid-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-line bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4 pb-4">
          <div>
            <h2 id="mark-paid-title" className="m-0 font-display text-xl font-extrabold text-ink">
              Marcar como pagado
            </h2>
            <p className="m-0 mt-1 text-sm text-muted">{account.name}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-md px-2 py-1 text-sm font-bold text-muted hover:bg-tab"
          >
            ✕
          </button>
        </div>

        {mpOpen && (
          <div role="alert" className="mb-4 rounded-lg bg-danger-soft px-4 py-3 text-sm font-medium text-danger">
            {SUPERADMIN_MESSAGES.mpSubscriptionActive}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          {/* Plan cards */}
          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Plan</legend>
            <div className="grid grid-cols-2 gap-3">
              {PAID_PLAN_IDS.map((id) => {
                const selected = plan === id;
                const price = PLAN_PRICES[id];
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setPlan(id);
                      if (!planLimitsFor(id).extraLocales) setExtraLocales(0);
                    }}
                    className={`cursor-pointer rounded-xl border p-3 text-left transition ${
                      selected
                        ? "border-primary bg-primary-soft ring-2 ring-primary/20"
                        : "border-line bg-white hover:bg-bg"
                    }`}
                  >
                    <p className="m-0 font-display text-base font-extrabold text-ink">{PLAN_NAMES[id]}</p>
                    <p className="m-0 mt-1 font-mono text-xs text-muted">
                      {formatArs(price.monthlyCents)} / mes
                    </p>
                  </button>
                );
              })}
            </div>
          </fieldset>

          {/* Extra locales stepper */}
          <div className="flex items-center justify-between gap-4 rounded-xl border border-line bg-bg px-4 py-3">
            <div>
              <p className="m-0 text-sm font-bold text-ink">Locales extra</p>
              <p className="m-0 text-xs text-muted">
                {allowsExtras
                  ? `${formatArs(EXTRA_LOCAL_PRICE.monthlyCents)} / mes c/u`
                  : SUPERADMIN_MESSAGES.extraLocalesProOnly}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!allowsExtras || effectiveExtras <= 0}
                onClick={() => setExtraLocales((n) => Math.max(0, n - 1))}
                className="h-8 w-8 cursor-pointer rounded-md border border-line bg-white font-bold disabled:cursor-not-allowed disabled:opacity-40"
              >
                −
              </button>
              <span className="w-7 text-center font-mono text-sm font-bold tabular-nums">{effectiveExtras}</span>
              <button
                type="button"
                disabled={!allowsExtras}
                onClick={() => setExtraLocales((n) => n + 1)}
                className="h-8 w-8 cursor-pointer rounded-md border border-line bg-white font-bold disabled:cursor-not-allowed disabled:opacity-40"
              >
                +
              </button>
            </div>
          </div>

          {/* Period chips */}
          <div className="flex flex-col gap-2">
            <span className="text-xs font-bold uppercase tracking-wide text-muted">Período</span>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { kind: "month", label: "+1 mes" },
                  { kind: "year", label: "+1 año" },
                  { kind: "until", label: "Elegir fecha" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.kind}
                  type="button"
                  onClick={() => setPeriodKind(opt.kind)}
                  className={`cursor-pointer rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                    periodKind === opt.kind
                      ? "bg-[#121528] text-white"
                      : "border border-line bg-white text-ink hover:bg-bg"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {periodKind === "until" && (
              <input
                type="date"
                value={untilDate}
                onChange={(e) => setUntilDate(e.target.value)}
                required
                className="mt-1 rounded-md border border-line px-3 py-2 font-mono text-sm"
              />
            )}
            <p className="m-0 text-xs text-muted">
              {preview ? (
                <>
                  Vencimiento resultante: <strong className="font-mono text-ink">{formatFullDateAr(preview.paidUntil)}</strong>
                </>
              ) : (
                <span className="text-danger">{SUPERADMIN_MESSAGES.dateMustBeAfterBase}</span>
              )}
            </p>
          </div>

          {/* Method + Amount */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-muted">
              Método
              <select
                value={method}
                onChange={(e) => setMethod(e.target.value as ManualPaymentMethod)}
                className="rounded-md border border-line bg-white px-3 py-2 text-sm font-medium text-ink"
              >
                {MANUAL_PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {MANUAL_PAYMENT_METHOD_LABELS[m]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-muted">
              Monto en ARS (opcional)
              <input
                type="text"
                inputMode="numeric"
                placeholder="Ej. 9990"
                value={amountPesos}
                onChange={(e) => setAmountPesos(e.target.value)}
                className="rounded-md border border-line px-3 py-2 font-mono text-sm font-medium text-ink"
              />
            </label>
          </div>

          {/* Note */}
          <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-muted">
            Nota (opcional)
            <input
              type="text"
              maxLength={300}
              placeholder="Ej. Comprobante #1234"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="rounded-md border border-line px-3 py-2 text-sm font-medium text-ink"
            />
          </label>

          <p className="m-0 rounded-lg bg-bg px-3 py-2.5 text-xs text-muted">
            Si ya tenía un plan manual vigente, el período se suma al vencimiento actual. Al vencer, el cron diario pasa la cuenta a Gratis automáticamente.
          </p>

          {createPayment.isError && (
            <p role="alert" className="m-0 text-sm font-medium text-danger">
              {createPayment.error.message}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-md border border-line bg-white px-4 py-2 text-sm font-bold text-ink hover:bg-bg"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={mpOpen || !preview || createPayment.isPending}
              className="cursor-pointer rounded-md bg-primary px-4 py-2 text-sm font-bold text-white transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {createPayment.isPending ? "Guardando…" : "Confirmar pago"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
