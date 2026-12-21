import { useState } from "react";
import { Link } from "react-router";
import {
  formatFullDateAr,
  PLAN_NAMES,
  planName,
  type AccountBillingSource,
  type SuperadminAccountFilter,
} from "@menucito/shared";
import { useAccounts } from "@/lib/api";

const FILTER_CHIPS: readonly { id: SuperadminAccountFilter | "all"; label: string }[] = [
  { id: "all", label: "Todos" },
  { id: "free", label: PLAN_NAMES.free },
  { id: "basic", label: PLAN_NAMES.basic },
  { id: "pro", label: PLAN_NAMES.pro },
  { id: "manual", label: "Pago manual" },
  { id: "expiring", label: "Por vencer (≤ 7d)" },
];

const BILLING_LABELS: Record<AccountBillingSource, string> = {
  mp: "Mercado Pago",
  manual: "Manual",
  none: "Ninguna",
};

export function AccountsPage() {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<SuperadminAccountFilter | undefined>(undefined);
  const [page, setPage] = useState(1);

  const { data, isPending, isError, error } = useAccounts({ q: search.trim() || undefined, filter, page });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="m-0 font-display text-2xl font-extrabold text-ink sm:text-3xl">Clientes</h1>
          <p className="m-0 mt-1 text-sm text-muted">Cuentas registradas en Sale Comanda.</p>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <KpiCard label="Cuentas" value={data?.kpis.totalAccounts ?? "—"} />
        <KpiCard label="Pago manual" value={data?.kpis.manualPaidAccounts ?? "—"} />
        <KpiCard
          label="Vencen en 7 días"
          value={data?.kpis.expiringSoonAccounts ?? "—"}
          highlight={Boolean(data && data.kpis.expiringSoonAccounts > 0)}
        />
      </div>

      {/* Search + filters */}
      <div className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4">
        <input
          type="search"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          placeholder="Buscar por local, slug o email del dueño…"
          className="w-full rounded-md border border-line px-3.5 py-2 text-sm text-ink placeholder:text-muted focus:border-primary focus:outline-none"
        />
        <div className="flex flex-wrap gap-2">
          {FILTER_CHIPS.map((chip) => {
            const active = (chip.id === "all" && !filter) || filter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => {
                  setFilter(chip.id === "all" ? undefined : chip.id);
                  setPage(1);
                }}
                className={`cursor-pointer rounded-full px-3 py-1 text-xs font-bold transition ${
                  active ? "bg-[#121528] text-white" : "border border-line bg-bg text-ink hover:bg-tab"
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-2xl border border-line bg-white">
        {isPending ? (
          <p className="m-0 p-6 text-sm text-muted">Cargando cuentas…</p>
        ) : isError ? (
          <p role="alert" className="m-0 p-6 text-sm text-danger">
            {error.message}
          </p>
        ) : data.accounts.length === 0 ? (
          <p className="m-0 p-6 text-sm text-muted">No hay cuentas para estos filtros.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-bg text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-3 font-bold">Cuenta</th>
                  <th className="px-4 py-3 font-bold">Dueño</th>
                  <th className="px-4 py-3 font-bold">Locales</th>
                  <th className="px-4 py-3 font-bold">Plan</th>
                  <th className="px-4 py-3 font-bold">Cobro</th>
                  <th className="px-4 py-3 font-bold">Vencimiento</th>
                  <th className="px-4 py-3 font-bold">Alta</th>
                  <th className="px-4 py-3 font-bold text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.accounts.map((acc) => (
                  <tr key={acc.id} className="hover:bg-bg/60">
                    <td className="px-4 py-3">
                      <div className="font-bold text-ink">{acc.name}</div>
                      {acc.slug && <div className="font-mono text-xs text-muted">/{acc.slug}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-ink">{acc.ownerName}</div>
                      <div className="font-mono text-xs text-muted">{acc.ownerEmail}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {acc.localesCount}
                      {acc.pausedLocalesCount > 0 && (
                        <span className="ml-1 text-warning">({acc.pausedLocalesCount} paus.)</span>
                      )}
                      {acc.extraLocales > 0 && <span className="ml-1 text-muted">+{acc.extraLocales} ext</span>}
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-block rounded-full bg-primary-soft px-2.5 py-0.5 text-xs font-bold text-primary">
                        {planName(acc.plan)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-muted">
                      {BILLING_LABELS[acc.billingSource]}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {acc.effectivePaidUntil ? (
                        <span className={acc.expiringSoon ? "rounded bg-warning-soft px-1.5 py-0.5 font-bold text-warning" : ""}>
                          {formatFullDateAr(acc.effectivePaidUntil)}
                        </span>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-muted">{formatFullDateAr(acc.createdAt)}</td>
                    <td className="px-4 py-3 text-right">
                      <Link
                        to={`/cuentas/${acc.id}`}
                        className="inline-flex items-center rounded-md border border-line bg-white px-3 py-1.5 text-xs font-bold text-ink hover:bg-bg"
                      >
                        Ver
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {data && data.total > data.limit && (
        <div className="flex items-center justify-between text-xs text-muted">
          <span>
            Página {data.page} de {Math.ceil(data.total / data.limit)} ({data.total} cuentas)
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="cursor-pointer rounded-md border border-line bg-white px-3 py-1.5 font-bold text-ink disabled:opacity-40"
            >
              Anterior
            </button>
            <button
              type="button"
              disabled={page * data.limit >= data.total}
              onClick={() => setPage((p) => p + 1)}
              className="cursor-pointer rounded-md border border-line bg-white px-3 py-1.5 font-bold text-ink disabled:opacity-40"
            >
              Siguiente
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function KpiCard({ label, value, highlight = false }: { label: string; value: number | string; highlight?: boolean }) {
  return (
    <div
      className={`rounded-2xl border p-4 ${
        highlight ? "border-warning/40 bg-warning-soft" : "border-line bg-white"
      }`}
    >
      <p className="m-0 text-xs font-bold uppercase tracking-wide text-muted">{label}</p>
      <p className="m-0 mt-1 font-display text-2xl font-extrabold tabular-nums text-ink">{value}</p>
    </div>
  );
}
