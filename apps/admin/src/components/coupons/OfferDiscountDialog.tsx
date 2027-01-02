import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  COUPON_MESSAGES,
  COUPON_STATUS_LABELS,
  MAX_MONEY_CENTS,
  addCalendarDays,
  localDateKey,
  type CouponKind,
  type CouponListItem,
  type OfferCouponRecipient,
} from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { QueryError } from "@/components/QueryError";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SkeletonList } from "@/components/ui/skeleton";
import { useAccess } from "@/lib/access";
import { useBackdropClose } from "@/lib/backdrop-close";
import {
  formatDateKey,
  useCoupons,
  useCreateSpecialCoupons,
  useOfferCoupon,
  usePatchCoupon,
} from "@/lib/coupons";
import { ApiError, useMyRestaurant } from "@/lib/restaurant";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useScrollLock } from "@/lib/use-scroll-lock";
import { cn } from "@/lib/utils";

export interface OfferDiscountCustomer {
  id: string;
  name: string;
}

export interface OfferDiscountDialogProps {
  customers: OfferDiscountCustomer[];
  onClose: () => void;
  onOffered: (recipients: OfferCouponRecipient[]) => void;
}

function isOfferable(coupon: CouponListItem): boolean {
  return coupon.status === "active" || coupon.status === "scheduled";
}

/** "Ofrecer descuento" (spec 28b): link an existing coupon or create 1-use personal special coupons. */
export function OfferDiscountDialog({ customers, onClose, onOffered }: OfferDiscountDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useScrollLock();
  const backdropClose = useBackdropClose(onClose);
  const { can } = useAccess();
  const { data: restaurant } = useMyRestaurant();
  const canCreateSpecial = can("coupons.edit");

  const [mode, setMode] = useState<"existing" | "special">("existing");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);
  const [page, setPage] = useState(1);
  // The whole coupon, so the choice survives a search or a page change.
  const [selectedCoupon, setSelectedCoupon] = useState<CouponListItem | null>(null);

  // Inline reactivation state for expired coupons
  const [editingDateId, setEditingDateId] = useState<string | null>(null);
  const [newEndsAt, setNewEndsAt] = useState("");

  // Special coupon form state
  const [todayKey] = useState(() => localDateKey(Date.now()));
  const defaultExpiry = addCalendarDays(todayKey, 30);
  const [kind, setKind] = useState<CouponKind>("percent");
  const [rawValue, setRawValue] = useState("15");
  const [endsAt, setEndsAt] = useState(defaultExpiry);
  const [error, setError] = useState<string | null>(null);

  const couponsQuery = useCoupons({
    q: debouncedSearch || undefined,
    restaurantId: restaurant?.id,
    sort: "offer",
    page,
  });
  const lastPage = couponsQuery.data ? Math.max(1, Math.ceil(couponsQuery.data.total / couponsQuery.data.pageSize)) : 1;
  const offerMutation = useOfferCoupon();
  const specialMutation = useCreateSpecialCoupons();
  const patchMutation = usePatchCoupon();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const coupons = couponsQuery.data?.items ?? [];
  const remainingGlobalUses =
    selectedCoupon && selectedCoupon.maxUses !== null
      ? Math.max(0, selectedCoupon.maxUses - selectedCoupon.usedCount)
      : null;

  async function handleSaveExpiry(coupon: CouponListItem) {
    if (!newEndsAt) return;
    setError(null);
    if (newEndsAt < todayKey) {
      setError(COUPON_MESSAGES.endsAtPast);
      return;
    }
    try {
      const updated = await patchMutation.mutateAsync({ id: coupon.id, body: { endsAt: newEndsAt } });
      setEditingDateId(null);
      setPage(1);
      if (isOfferable(updated)) setSelectedCoupon(updated);
      toast.success(
        coupon.audience === "everyone"
          ? `${coupon.code} vuelve a funcionar para todos, no solo para estos clientes`
          : `Fecha de ${coupon.code} actualizada`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No pudimos actualizar la fecha del cupón.");
    }
  }

  async function handleSubmitExisting() {
    if (!selectedCoupon) return;
    setError(null);
    try {
      const res = await offerMutation.mutateAsync({
        couponId: selectedCoupon.id,
        customerIds: customers.map((c) => c.id),
      });
      onOffered(res.recipients);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No pudimos vincular el cupón.");
    }
  }

  async function handleSubmitSpecial() {
    setError(null);
    const num = Number(rawValue);
    const value = kind === "percent" ? num : Math.round(num * 100);
    if (kind === "percent" && (!Number.isInteger(value) || value < 1 || value > 100)) {
      setError(COUPON_MESSAGES.percentInvalid);
      return;
    }
    if (kind === "fixed" && !(value >= 1 && value <= MAX_MONEY_CENTS)) {
      setError(COUPON_MESSAGES.fixedInvalid);
      return;
    }
    if (endsAt && endsAt < todayKey) {
      setError(COUPON_MESSAGES.endsAtPast);
      return;
    }
    try {
      const res = await specialMutation.mutateAsync({
        customerIds: customers.map((c) => c.id),
        kind,
        value,
        endsAt: endsAt || null,
      });
      onOffered(res.recipients);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No pudimos crear los cupones especiales.");
    }
  }

  const titleLabel =
    customers.length === 1 ? `Ofrecer descuento a ${customers[0]!.name}` : `Ofrecer descuento a ${customers.length} clientes`;

  return (
    <dialog
      ref={dialogRef}
      aria-label="Ofrecer descuento"
      onClose={onClose}
      {...backdropClose}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto border-0 bg-bg p-4 text-ink backdrop:bg-black/40 open:block sm:m-auto sm:h-fit sm:max-h-[90dvh] sm:w-[calc(100%-2rem)] sm:max-w-[600px] sm:rounded-2xl sm:border sm:border-line sm:p-6 sm:shadow-2xl"
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="m-0 font-display text-xl font-extrabold">{titleLabel}</h2>
            <p className="m-0 mt-0.5 text-sm text-muted">
              Elegí un cupón existente o creá uno especial. Después te armamos el mensaje de WhatsApp.
            </p>
          </div>
          <Button type="button" variant="outline" onClick={onClose} aria-label="Cerrar" className="size-11 min-h-11 shrink-0 p-0">
            ✕
          </Button>
        </div>

        {canCreateSpecial && (
          <div role="tablist" aria-label="Tipo de oferta" className="grid grid-cols-2 gap-2">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "existing"}
              onClick={() => {
                setMode("existing");
                setError(null);
              }}
              className={cn(
                "min-h-11 cursor-pointer rounded-xl border px-3 text-sm font-bold",
                mode === "existing" ? "border-primary bg-primary-soft text-ink" : "border-line bg-white text-muted",
              )}
            >
              Usar uno existente
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "special"}
              onClick={() => {
                setMode("special");
                setError(null);
              }}
              className={cn(
                "min-h-11 cursor-pointer rounded-xl border px-3 text-sm font-bold",
                mode === "special" ? "border-primary bg-primary-soft text-ink" : "border-line bg-white text-muted",
              )}
            >
              Crear uno especial
            </button>
          </div>
        )}

        {error && <Notice tone="error">{error}</Notice>}

        {mode === "existing" ? (
          <div className="flex flex-col gap-3">
            <Input
              type="search"
              placeholder="Buscar por código…"
              aria-label="Buscar cupón por código"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />

            {couponsQuery.isLoading || couponsQuery.isPlaceholderData ? (
              <SkeletonList label="Cargando cupones" />
            ) : couponsQuery.isError ? (
              <QueryError message="No pudimos cargar los cupones." onRetry={() => void couponsQuery.refetch()} />
            ) : coupons.length === 0 ? (
              <div className="rounded-2xl border border-line bg-white p-6 text-center text-sm text-muted">
                {debouncedSearch ? "Ningún cupón coincide con la búsqueda." : "No hay cupones que valgan en este local."}
              </div>
            ) : (
              <ul className="m-0 flex max-h-[300px] list-none flex-col gap-2 overflow-y-auto p-0">
                {coupons.map((coupon) => {
                  const offerable = isOfferable(coupon);
                  const selected = selectedCoupon?.id === coupon.id;
                  const remaining =
                    coupon.maxUses !== null ? `${Math.max(0, coupon.maxUses - coupon.usedCount)} usos restantes` : "Usos ilimitados";
                  const isEditingDate = editingDateId === coupon.id;

                  return (
                    <li
                      key={coupon.id}
                      className={cn(
                        "rounded-2xl border p-3 transition-colors",
                        offerable
                          ? selected
                            ? "border-primary bg-primary-soft/50"
                            : "border-line bg-white hover:border-line-strong"
                          : "border-line bg-bg/70 text-muted opacity-75",
                      )}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <button
                          type="button"
                          disabled={!offerable}
                          aria-pressed={selected}
                          onClick={() => setSelectedCoupon(coupon)}
                          className={cn(
                            "flex flex-1 flex-col gap-1 text-left",
                            offerable ? "cursor-pointer" : "cursor-not-allowed",
                          )}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-extrabold text-ink">{coupon.code}</span>
                            <span className="text-sm font-semibold text-ink">{coupon.summary}</span>
                            {coupon.status !== "active" && (
                              <Badge tone={coupon.status === "scheduled" ? "warning" : "subtle"}>
                                {COUPON_STATUS_LABELS[coupon.status]}
                              </Badge>
                            )}
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
                            <span>{remaining}</span>
                            {coupon.status === "scheduled" && coupon.startsAt && (
                              <span>Vale desde el {formatDateKey(coupon.startsAt)}</span>
                            )}
                            <span>
                              {coupon.endsAt ? `Vence el ${formatDateKey(coupon.endsAt)}` : "Sin vencimiento"}
                            </span>
                          </div>
                        </button>

                        {coupon.status === "expired" && coupon.canEdit && !isEditingDate && (
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-9 shrink-0 px-3 text-xs font-bold"
                            onClick={() => {
                              setEditingDateId(coupon.id);
                              setNewEndsAt(defaultExpiry);
                            }}
                          >
                            Cambiar fecha
                          </Button>
                        )}
                      </div>

                      {isEditingDate && (
                        <div className="mt-3 flex flex-col gap-2 border-t border-line pt-3">
                          {coupon.audience === "everyone" && (
                            <p className="m-0 text-xs font-semibold text-amber-800">
                              {coupon.code} vuelve a funcionar para todos, no solo para estos clientes.
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-2">
                            <Input
                              type="date"
                              value={newEndsAt}
                              min={todayKey}
                              onChange={(e) => setNewEndsAt(e.target.value)}
                              className="flex-1"
                            />
                            <Button
                              type="button"
                              disabled={!newEndsAt || patchMutation.isPending}
                              loading={patchMutation.isPending}
                              onClick={() => void handleSaveExpiry(coupon)}
                              className="min-h-10 px-3 text-xs font-bold"
                            >
                              {patchMutation.isPending ? "Guardando…" : "Guardar"}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => setEditingDateId(null)}
                              className="min-h-10 px-3 text-xs"
                            >
                              Cancelar
                            </Button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {lastPage > 1 && (
              <nav aria-label="Páginas de cupones" className="flex items-center justify-between gap-2 text-sm text-muted">
                <span>
                  Página {page} de {lastPage}
                </span>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={page <= 1}
                    onClick={() => setPage(page - 1)}
                    className="min-h-10 px-3 text-xs font-bold"
                  >
                    Anterior
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={page >= lastPage}
                    onClick={() => setPage(page + 1)}
                    className="min-h-10 px-3 text-xs font-bold"
                  >
                    Siguiente
                  </Button>
                </div>
              </nav>
            )}

            {selectedCoupon && (
              <p className="m-0 text-sm text-muted">
                Elegiste <strong className="font-mono text-ink">{selectedCoupon.code}</strong>
              </p>
            )}

            {selectedCoupon && remainingGlobalUses !== null && remainingGlobalUses < customers.length && (
              <Notice tone="warning">
                A <strong>{selectedCoupon.code}</strong> le{" "}
                {remainingGlobalUses === 1 ? "queda 1 uso" : `quedan ${remainingGlobalUses} usos`} en total y elegiste{" "}
                {customers.length} clientes. Igual podés seguir.
              </Notice>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={onClose} className="min-h-11 px-4 text-sm">
                Cancelar
              </Button>
              <Button
                type="button"
                disabled={!selectedCoupon || offerMutation.isPending}
                loading={offerMutation.isPending}
                onClick={() => void handleSubmitExisting()}
                className="min-h-11 px-5 text-sm font-bold"
              >
                {offerMutation.isPending ? "Vinculando…" : "Vincular y armar WhatsApp"}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4">
            <p className="m-0 text-xs text-muted">
              {customers.length === 1
                ? "Se crea un cupón personal de 1 solo uso para toda la compra, válido en este local."
                : `Se crean ${customers.length} cupones personales (uno por cliente, 1 solo uso cada uno), válidos en este local.`}
            </p>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setKind("percent");
                  setRawValue("15");
                }}
                className={cn(
                  "min-h-11 cursor-pointer rounded-xl border text-sm font-bold",
                  kind === "percent" ? "border-primary bg-primary-soft text-ink" : "border-line bg-white text-muted",
                )}
              >
                Porcentaje (%)
              </button>
              <button
                type="button"
                onClick={() => {
                  setKind("fixed");
                  setRawValue("2000");
                }}
                className={cn(
                  "min-h-11 cursor-pointer rounded-xl border text-sm font-bold",
                  kind === "fixed" ? "border-primary bg-primary-soft text-ink" : "border-line bg-white text-muted",
                )}
              >
                Monto fijo ($)
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs font-bold text-muted">
                {kind === "percent" ? "Descuento (%)" : "Descuento ($)"}
                <Input
                  type="number"
                  min={1}
                  max={kind === "percent" ? 100 : undefined}
                  step={1}
                  value={rawValue}
                  onChange={(e) => setRawValue(e.target.value)}
                />
              </label>

              <label className="flex flex-col gap-1 text-xs font-bold text-muted">
                Vencimiento (opcional)
                <Input
                  type="date"
                  value={endsAt}
                  min={todayKey}
                  onChange={(e) => setEndsAt(e.target.value)}
                />
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={onClose} className="min-h-11 px-4 text-sm">
                Cancelar
              </Button>
              <Button
                type="button"
                disabled={specialMutation.isPending}
                loading={specialMutation.isPending}
                onClick={() => void handleSubmitSpecial()}
                className="min-h-11 px-5 text-sm font-bold"
              >
                {specialMutation.isPending
                  ? "Creando…"
                  : customers.length === 1
                    ? "Crear y armar WhatsApp"
                    : `Crear ${customers.length} cupones y armar WhatsApp`}
              </Button>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
