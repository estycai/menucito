import { useState } from "react";
import { Link } from "react-router";
import {
  COUPON_STATUSES,
  COUPON_STATUS_LABELS,
  type CouponListItem,
  type CouponStatus,
} from "@menucito/shared";
import { CouponMessageDialog } from "@/components/coupons/CouponMessageDialog";
import { QueryError } from "@/components/QueryError";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SkeletonTable } from "@/components/ui/skeleton";
import { useAccess } from "@/lib/access";
import { formatDateKey, useCoupons } from "@/lib/coupons";
import { useMyRestaurant } from "@/lib/restaurant";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useDocumentTitle } from "@/lib/use-document-title";

function statusTone(status: CouponStatus): "success" | "warning" | "danger" | "subtle" {
  switch (status) {
    case "active":
      return "success";
    case "scheduled":
      return "warning";
    case "exhausted":
    case "expired":
      return "danger";
    case "inactive":
      return "subtle";
  }
}

function formatDateAr(dateKey: string | null): string {
  return dateKey ? formatDateKey(dateKey) : "Sin vencimiento";
}

function formatLocales(item: CouponListItem): string {
  if (item.allLocales) return "Todos los locales";
  if (item.locales.length === 0) return "—";
  if (item.locales.length <= 2) return item.locales.map((l) => l.name).join(", ");
  return `${item.locales[0]!.name} y ${item.locales.length - 1} más`;
}

export function CouponsPage() {
  useDocumentTitle("Cupones");
  const { can } = useAccess();
  const { data: me } = useMyRestaurant();
  const locales = me?.locales ?? [];
  const multiLocale = locales.length > 1;
  const canCreate = can("coupons.edit");

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<CouponStatus | "">("");
  const [restaurantId, setRestaurantId] = useState("");
  const [page, setPage] = useState(1);
  const [messageOpen, setMessageOpen] = useState(false);
  const debouncedQ = useDebouncedValue(search, 250);

  const query = useCoupons({
    q: debouncedQ || undefined,
    status: status || undefined,
    restaurantId: restaurantId || undefined,
    page,
  });

  const data = query.data;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="m-0 font-display text-2xl font-extrabold text-ink">Cupones</h1>
          <p className="m-0 mt-1 text-sm text-muted">Creá códigos de descuento para tus clientes y medí su uso.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11 px-4 text-sm font-bold"
            onClick={() => setMessageOpen(true)}
          >
            Mensaje de WhatsApp
          </Button>
          {canCreate && (
            <Link
              to="/cupones/nuevo"
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-primary px-4 text-sm font-bold text-white shadow-xs transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              Nuevo cupón
            </Link>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="min-w-[200px] flex-1">
          <Input
            type="search"
            aria-label="Buscar por código o cliente vinculado"
            placeholder="Buscar por código o cliente vinculado…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <select
          aria-label="Filtrar por estado"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as CouponStatus | "");
            setPage(1);
          }}
          className="min-h-11 rounded-xl border border-line bg-white px-3 text-sm text-ink outline-none focus:border-primary"
        >
          <option value="">Todos los estados</option>
          {COUPON_STATUSES.map((s) => (
            <option key={s} value={s}>
              {COUPON_STATUS_LABELS[s]}
            </option>
          ))}
        </select>
        {multiLocale && (
          <select
            aria-label="Filtrar por local"
            value={restaurantId}
            onChange={(e) => {
              setRestaurantId(e.target.value);
              setPage(1);
            }}
            className="min-h-11 rounded-xl border border-line bg-white px-3 text-sm text-ink outline-none focus:border-primary"
          >
            <option value="">Todos los locales</option>
            {locales.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {query.isError ? (
        <QueryError
          message="No pudimos cargar los cupones."
          onRetry={() => void query.refetch()}
          retrying={query.isRefetching}
        />
      ) : query.isLoading || query.isPlaceholderData ? (
        <SkeletonTable label="Cargando cupones" columns={multiLocale ? 6 : 5} />
      ) : !data || data.items.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-line-strong bg-white p-10 text-center">
          <p className="m-0 text-base font-bold text-ink">
            {search || status || restaurantId ? "No hay cupones con esos filtros" : "Todavía no creaste cupones"}
          </p>
          <p className="m-0 text-sm text-muted">
            {search || status || restaurantId
              ? "Probá limpiando los filtros para ver todos tus cupones."
              : "Creá tu primer cupón de porcentaje o monto fijo para atraer pedidos."}
          </p>
          {canCreate && !search && !status && !restaurantId && (
            <Link
              to="/cupones/nuevo"
              className="mt-1 inline-flex min-h-11 items-center justify-center rounded-xl bg-primary px-4 text-sm font-bold text-white"
            >
              Crear primer cupón
            </Link>
          )}
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden overflow-hidden rounded-2xl border border-line bg-white md:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-bg/60 text-xs font-bold uppercase tracking-wide text-muted">
                  <th className="px-4 py-3">Código</th>
                  <th className="px-4 py-3">Descuento</th>
                  <th className="px-4 py-3">Usos</th>
                  <th className="px-4 py-3">Vencimiento</th>
                  {multiLocale && <th className="px-4 py-3">Locales</th>}
                  <th className="px-4 py-3">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.items.map((item) => (
                  <tr key={item.id} className="hover:bg-bg/40">
                    <td className="px-4 py-3 whitespace-nowrap font-mono font-bold text-ink">
                      <Link to={`/cupones/${item.id}`} className="text-link hover:underline">
                        {item.code}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-ink">{item.summary}</td>
                    <td className="px-4 py-3 text-ink">
                      {item.maxUses != null ? `${item.usedCount} / ${item.maxUses}` : item.usedCount}
                    </td>
                    <td className="px-4 py-3 text-muted">{formatDateAr(item.endsAt)}</td>
                    {multiLocale && <td className="px-4 py-3 text-muted">{formatLocales(item)}</td>}
                    <td className="px-4 py-3">
                      <Badge tone={statusTone(item.status)}>{COUPON_STATUS_LABELS[item.status]}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <ul className="m-0 flex list-none flex-col gap-3 p-0 md:hidden">
            {data.items.map((item) => (
              <li key={item.id}>
                <Link
                  to={`/cupones/${item.id}`}
                  className="flex flex-col gap-2 rounded-2xl border border-line bg-white p-4 text-ink no-underline hover:border-primary"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-base font-extrabold text-link">{item.code}</span>
                    <Badge tone={statusTone(item.status)}>{COUPON_STATUS_LABELS[item.status]}</Badge>
                  </div>
                  <div className="text-sm font-semibold">{item.summary}</div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                    <span>
                      Usos: {item.maxUses != null ? `${item.usedCount} / ${item.maxUses}` : item.usedCount}
                    </span>
                    <span>{item.endsAt ? `Vence: ${formatDateAr(item.endsAt)}` : "Sin vencimiento"}</span>
                    {multiLocale && <span>{formatLocales(item)}</span>}
                  </div>
                </Link>
              </li>
            ))}
          </ul>

          {totalPages > 1 && (
            <div className="flex items-center justify-between pt-2">
              <span className="text-xs text-muted">
                Página {data.page} de {totalPages} ({data.total} cupones)
              </span>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 px-4 text-sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Anterior
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 px-4 text-sm"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Siguiente
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      {messageOpen && <CouponMessageDialog onClose={() => setMessageOpen(false)} />}
    </div>
  );
}
