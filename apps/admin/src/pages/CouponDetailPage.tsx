import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import {
  COUPON_STATUS_LABELS,
  formatArs,
  formatCustomerPhone,
  formatLocalDateTime,
  couponUsableByCustomer,
  localDateKey,
  type CouponStatus,
  type CouponTargetDetail,
  type OfferCouponRecipient,
} from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SendCouponDialog } from "@/components/coupons/SendCouponDialog";
import { QueryError } from "@/components/QueryError";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SkeletonCards, SkeletonList } from "@/components/ui/skeleton";
import { useAccess } from "@/lib/access";
import { formatCouponDates, useCouponDetail, useCouponOrders, useDeleteCoupon, useUpdateCoupon } from "@/lib/coupons";
import { ApiError, useMyRestaurant } from "@/lib/restaurant";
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

/** Names of the chosen products and categories under each locale. */
function targetsByLocale(targets: readonly CouponTargetDetail[]): [string, string[]][] {
  const groups = new Map<string, string[]>();
  for (const target of targets) {
    const name = target.productName ?? (target.categoryName ? `Categoría ${target.categoryName}` : null);
    if (name) groups.set(target.restaurantName, [...(groups.get(target.restaurantName) ?? []), name]);
  }
  return [...groups];
}

export function CouponDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [sendRecipients, setSendRecipients] = useState<OfferCouponRecipient[] | null>(null);
  const { can } = useAccess();
  const canOffer = can("coupons.offer");

  const detailQuery = useCouponDetail(id);
  const ordersQuery = useCouponOrders(id, page);
  const updateMutation = useUpdateCoupon(id ?? "");
  const deleteMutation = useDeleteCoupon();

  const coupon = detailQuery.data;
  const { data: me } = useMyRestaurant();
  const multiLocale = (me?.locales ?? []).length > 1;
  // The message links to the active locale, so the coupon must be valid there and still have a use for the customer.
  const validHere = Boolean(coupon && me && (coupon.allLocales || coupon.locales.some((l) => l.id === me.id)));
  const sendable =
    coupon && validHere
      ? (coupon.linkedCustomers ?? []).filter(
          (c) =>
            c.customerId &&
            couponUsableByCustomer({
              status: coupon.status,
              maxUsesPerCustomer: coupon.maxUsesPerCustomer,
              extraUses: c.extraUses,
              usedCount: c.usedCount,
            }),
        )
      : [];
  useDocumentTitle(coupon ? `Cupón ${coupon.code}` : "Detalle del cupón");

  async function handleToggleActive() {
    if (!coupon) return;
    try {
      await updateMutation.mutateAsync({ active: !coupon.active });
      toast.success(coupon.active ? "Cupón desactivado" : "Cupón activado");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "No pudimos actualizar el cupón.");
    }
  }

  async function handleDelete() {
    if (!coupon) return;
    try {
      await deleteMutation.mutateAsync(coupon.id);
      toast.success(`Cupón ${coupon.code} borrado`);
      navigate("/cupones");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "No pudimos borrar el cupón.");
      setConfirmDelete(false);
    }
  }

  if (detailQuery.isLoading) {
    return <SkeletonCards label="Cargando cupón" cards={3} className="mx-auto w-full max-w-[1040px]" />;
  }
  if (detailQuery.isError || !coupon) {
    return (
      <QueryError
        message="No pudimos cargar este cupón."
        onRetry={() => void detailQuery.refetch()}
        retrying={detailQuery.isRefetching}
      />
    );
  }

  const ordersData = ordersQuery.data;
  const totalPages = ordersData ? Math.max(1, Math.ceil(ordersData.total / ordersData.pageSize)) : 1;

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/cupones" className="text-xs font-bold text-link hover:underline">
            ← Volver a cupones
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-2.5">
            <h1 className="m-0 font-mono text-2xl font-extrabold text-ink">{coupon.code}</h1>
            <Badge tone={statusTone(coupon.status)} size="md">
              {COUPON_STATUS_LABELS[coupon.status]}
            </Badge>
          </div>
          <p className="m-0 mt-1 text-sm text-muted">{coupon.summary}</p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11 px-4 text-sm"
            onClick={() => {
              void navigator.clipboard.writeText(coupon.code);
              toast.success("Código copiado");
            }}
          >
            Copiar código
          </Button>
          {coupon.canEdit && (
            <>
              <Link
                to={`/cupones/${coupon.id}/editar`}
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-line-strong bg-white px-4 text-sm font-bold text-ink hover:bg-bg"
              >
                Editar
              </Link>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 px-4 text-sm"
                disabled={updateMutation.isPending}
                loading={updateMutation.isPending}
                onClick={() => void handleToggleActive()}
              >
                {coupon.active ? "Desactivar" : "Activar"}
              </Button>
              {coupon.canDelete && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setConfirmDelete(true)}
                  className="min-h-11 border-danger/40 px-4 text-sm text-danger hover:bg-danger/10"
                >
                  Borrar
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {!coupon.canEdit && (
        <Notice tone="info">
          Este cupón está en modo lectura (cubre locales a los que no tenés acceso o estás en modo soporte).
        </Notice>
      )}

      {coupon.localesWithoutTargets.length > 0 && (
        <Notice tone="warning">
          {coupon.localesWithoutTargets.map((l) => `${l.name}: ningún producto`).join(" · ")}
        </Notice>
      )}

      {/* KPIs */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-line bg-white p-4">
          <div className="text-xs font-bold uppercase tracking-wide text-muted">Usos</div>
          <div className="mt-1 font-display text-2xl font-extrabold text-ink">
            {coupon.maxUses != null ? `${coupon.usedCount} / ${coupon.maxUses}` : coupon.usedCount}
          </div>
        </div>
        <div className="rounded-2xl border border-line bg-white p-4">
          <div className="text-xs font-bold uppercase tracking-wide text-muted">Total descontado</div>
          <div className="mt-1 font-display text-2xl font-extrabold text-ink">
            {formatArs(coupon.totalDiscountCents)}
          </div>
        </div>
        <div className="rounded-2xl border border-line bg-white p-4">
          <div className="text-xs font-bold uppercase tracking-wide text-muted">Ventas con cupón</div>
          <div className="mt-1 font-display text-2xl font-extrabold text-ink">
            {formatArs(coupon.totalSalesCents)}
          </div>
        </div>
      </div>

      {/* Details card */}
      <div className="grid gap-4 md:grid-cols-2">
        <section className="flex flex-col gap-2 rounded-2xl border border-line bg-white p-5 text-sm">
          <h2 className="m-0 font-display text-base font-extrabold">Condiciones</h2>
          <div className="flex justify-between">
            <span className="text-muted">Alcance</span>
            <span className="font-semibold">
              {coupon.scope === "all" ? "Toda la compra" : coupon.targets.length === 1
                  ? "1 producto o categoría"
                  : `${coupon.targets.length} productos o categorías`}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Público</span>
            <span className="font-semibold">
              {coupon.audience === "everyone"
                ? "Todos"
                : `Solo vinculados (${coupon.linkedCustomersCount})`}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Usos por cliente</span>
            <span className="font-semibold">{coupon.maxUsesPerCustomer ?? "Ilimitados"}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Compra mínima</span>
            <span className="font-semibold">
              {coupon.minOrderCents != null ? formatArs(coupon.minOrderCents) : "Sin mínimo"}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Vigencia</span>
            <span className="font-semibold">
              {formatCouponDates(coupon.startsAt, coupon.endsAt)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Locales</span>
            <span className="font-semibold">
              {coupon.allLocales ? "Todos los locales" : coupon.locales.map((l) => l.name).join(", ")}
            </span>
          </div>
          {coupon.targets.length > 0 && (
            <div className="mt-1 flex max-h-48 flex-col gap-2 overflow-y-auto border-t border-line pt-3">
              {targetsByLocale(coupon.targets).map(([locale, names]) => (
                <div key={locale}>
                  <div className="text-xs font-bold text-muted">{multiLocale ? locale : "Productos"}</div>
                  <div className="font-semibold">{names.join(", ")}</div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="flex flex-col gap-2 rounded-2xl border border-line bg-white p-5 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 font-display text-base font-extrabold">
              Clientes vinculados ({coupon.linkedCustomersCount})
            </h2>
            {canOffer &&
              sendable.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-9 px-3 text-xs font-bold"
                  onClick={() => {
                    const list: OfferCouponRecipient[] = sendable.map((c) => ({
                        customerId: c.customerId!,
                        name: c.name ?? formatCustomerPhone(c.phone),
                        phone: c.phone,
                        whatsappOptOut: Boolean(c.whatsappOptOut),
                        whatsappOptInAt: c.whatsappOptInAt ?? null,
                        couponId: coupon.id,
                        code: coupon.code,
                        kind: coupon.kind,
                        value: coupon.value,
                        capCents: coupon.capCents,
                        scope: coupon.scope,
                        summary: coupon.summary,
                        endsAt: coupon.endsAt,
                        whatsappOpenedAt: c.whatsappOpenedAt,
                        extraUsesAdded: 0,
                      }));
                    setSendRecipients(list);
                  }}
                >
                  Enviar por WhatsApp
                </Button>
              )}
          </div>
          {coupon.linkedCustomers === null ? (
            <p className="m-0 text-muted">
              {coupon.linkedCustomersCount} clientes vinculados (necesitás permiso de Clientes para ver sus nombres).
            </p>
          ) : coupon.linkedCustomers.length === 0 ? (
            <p className="m-0 text-muted">
              {coupon.audience === "everyone"
                ? "Cualquier cliente puede usarlo."
                : "Todavía no vinculaste clientes, así que nadie puede usarlo."}
            </p>
          ) : (
            <ul className="m-0 flex max-h-48 list-none flex-col divide-y divide-line overflow-y-auto p-0">
              {coupon.linkedCustomers.map((c) => (
                <li key={c.phone} className="flex items-center justify-between gap-2 py-2">
                  <div>
                    <div className="font-semibold text-ink">{c.name ?? formatCustomerPhone(c.phone)}</div>
                    <div className="text-xs text-muted">
                      {formatCustomerPhone(c.phone)}
                      {c.locales.length > 0 ? ` · ${c.locales.join(", ")}` : ""}
                      {c.whatsappOpenedAt
                        ? ` · WhatsApp abierto el ${localDateKey(c.whatsappOpenedAt).slice(8, 10)}/${localDateKey(c.whatsappOpenedAt).slice(5, 7)}`
                        : ""}
                    </div>
                  </div>
                  <span className="text-xs font-bold text-muted">
                    {c.usedCount} {c.usedCount === 1 ? "uso" : "usos"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Orders */}
      <section className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-5">
        <h2 className="m-0 font-display text-base font-extrabold">Pedidos</h2>
        {ordersQuery.isLoading || ordersQuery.isPlaceholderData ? (
          <SkeletonList label="Cargando pedidos" />
        ) : !ordersData || ordersData.items.length === 0 ? (
          <p className="m-0 text-sm text-muted">Todavía ningún pedido usó este cupón.</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-line text-xs font-bold uppercase text-muted">
                    <th className="py-2 pr-3">Pedido</th>
                    <th className="py-2 pr-3">Fecha</th>
                    <th className="py-2 pr-3">Cliente</th>
                    <th className="py-2 pr-3">Descuento</th>
                    <th className="py-2 pr-3">Total</th>
                    <th className="py-2">Estado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {ordersData.items.map((o) => {
                    const cancelled = o.status === "cancelled";
                    return (
                      <tr key={o.id} className={cancelled ? "text-muted" : ""}>
                        <td className="py-2.5 pr-3 font-bold">
                          #{o.number} · {o.restaurantName}
                        </td>
                        <td className="py-2.5 pr-3 text-xs">{formatLocalDateTime(o.createdAt)}</td>
                        <td className="py-2.5 pr-3">{o.customerName}</td>
                        <td className="py-2.5 pr-3 font-semibold">−{formatArs(o.discountCents)}</td>
                        <td className="py-2.5 pr-3 font-semibold">{formatArs(o.totalCents)}</td>
                        <td className="py-2.5">
                          {cancelled ? (
                            <Badge tone="subtle">Uso devuelto</Badge>
                          ) : (
                            <Badge tone="success">Aplicado</Badge>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {totalPages > 1 && (
              <div className="flex items-center justify-between pt-2">
                <span className="text-xs text-muted">
                  Página {ordersData.page} de {totalPages}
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
      </section>

      {sendRecipients && (
        <SendCouponDialog recipients={sendRecipients} onClose={() => setSendRecipients(null)} />
      )}

      {confirmDelete && (
        <ConfirmDialog
          title={`Borrar ${coupon.code}`}
          confirmLabel="Borrar"
          pending={deleteMutation.isPending}
          onConfirm={() => void handleDelete()}
          onCancel={() => setConfirmDelete(false)}
        >
          ¿Seguro que querés borrar este cupón? Esta acción no se puede deshacer.
        </ConfirmDialog>
      )}
    </div>
  );
}
