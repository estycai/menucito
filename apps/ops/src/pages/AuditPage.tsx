import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { formatLocalDateTime, type AuditOrigin } from "@menucito/shared";
import { useAccounts, useAuditLog } from "@/lib/api";

export function AuditPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [accountId, setAccountId] = useState(searchParams.get("accountId") ?? "");
  const [origin, setOrigin] = useState<AuditOrigin | "">((searchParams.get("origin") as AuditOrigin) || "");
  const [from, setFrom] = useState(searchParams.get("from") ?? "");
  const [cursor, setCursor] = useState<string | undefined>(undefined);

  const accounts = useAccounts({});
  const { data, isPending, isError, error } = useAuditLog({
    accountId: accountId.trim() || undefined,
    origin: origin || undefined,
    from: from || undefined,
    cursor,
  });

  function resetPagination(next: { accountId?: string; origin?: AuditOrigin | ""; from?: string }) {
    const a = next.accountId ?? accountId;
    const o = next.origin ?? origin;
    const f = next.from ?? from;
    setCursor(undefined);
    const sp = new URLSearchParams();
    if (a.trim()) sp.set("accountId", a.trim());
    if (o) sp.set("origin", o);
    if (f) sp.set("from", f);
    setSearchParams(sp, { replace: true });
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="m-0 font-display text-2xl font-extrabold text-ink sm:text-3xl">Auditoría</h1>
        <p className="m-0 mt-1 text-sm text-muted">Registro inmutable de acciones del panel y del modo soporte.</p>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 gap-3 rounded-2xl border border-line bg-white p-4 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-muted">
          Cuenta
          <select
            value={accountId}
            onChange={(e) => {
              setAccountId(e.target.value);
              resetPagination({ accountId: e.target.value });
            }}
            className="rounded-md border border-line bg-white px-3 py-2 text-sm text-ink"
          >
            <option value="">Todas las cuentas</option>
            {accounts.data?.accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-muted">
          Origen
          <select
            value={origin}
            onChange={(e) => {
              const val = e.target.value as AuditOrigin | "";
              setOrigin(val);
              resetPagination({ origin: val });
            }}
            className="rounded-md border border-line bg-white px-3 py-2 text-sm text-ink"
          >
            <option value="">Todos</option>
            <option value="panel">Panel</option>
            <option value="support">Soporte</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-bold uppercase tracking-wide text-muted">
          Desde
          <input
            type="date"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              resetPagination({ from: e.target.value });
            }}
            className="rounded-md border border-line px-3 py-2 font-mono text-xs text-ink"
          />
        </label>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-2xl border border-line bg-white">
        {isPending ? (
          <p className="m-0 p-6 text-sm text-muted">Cargando auditoría…</p>
        ) : isError ? (
          <p role="alert" className="m-0 p-6 text-sm text-danger">
            {error.message}
          </p>
        ) : data.entries.length === 0 ? (
          <p className="m-0 p-6 text-sm text-muted">No hay registros para estos filtros.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-bg text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-3 font-bold">Cuándo</th>
                  <th className="px-4 py-3 font-bold">Origen</th>
                  <th className="px-4 py-3 font-bold">Cuenta / Local</th>
                  <th className="px-4 py-3 font-bold">Acción</th>
                  <th className="px-4 py-3 font-bold">Resultado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.entries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-bg/50">
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-muted">
                      {formatLocalDateTime(new Date(entry.at).getTime())}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          entry.origin === "panel"
                            ? "bg-primary-soft text-primary"
                            : "bg-[#F4DE6E] text-[#121528]"
                        }`}
                      >
                        {entry.origin === "panel" ? "Panel" : "Soporte"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <Link to={`/cuentas/${entry.accountId}`} className="font-bold text-link hover:underline">
                        {entry.accountName ?? entry.accountId}
                      </Link>
                      {entry.restaurantName && (
                        <div className="text-muted">{entry.restaurantName}</div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-ink">{entry.label}</div>
                      {entry.detail && <div className="font-mono text-xs text-muted">{entry.detail}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-block rounded-full px-2.5 py-0.5 font-mono text-[11px] font-bold ${
                          entry.result === "ok"
                            ? "bg-success-soft text-success"
                            : "bg-danger-soft text-danger"
                        }`}
                      >
                        {entry.result === "ok" ? "OK" : `Error ${entry.status}`}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {data?.nextCursor && (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => setCursor(data.nextCursor ?? undefined)}
            className="cursor-pointer rounded-md border border-line bg-white px-4 py-2 text-xs font-bold text-ink hover:bg-bg"
          >
            Siguiente página →
          </button>
        </div>
      )}
    </div>
  );
}
