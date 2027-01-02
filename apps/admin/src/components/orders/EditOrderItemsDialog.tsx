import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  MAX_LINE_QUANTITY,
  MAX_MONEY_CENTS,
  displayPriceCents,
  formatArs,
  type EditOrderItemsRequest,
  type OrderDetail,
  type OrderEditPreview,
  type PublicMenuProduct,
} from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { QueryError } from "@/components/QueryError";
import { ManualProductDialog, type ManualProductSelection } from "@/components/orders/new-order/ManualProductDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SkeletonList } from "@/components/ui/skeleton";
import { useBackdropClose } from "@/lib/backdrop-close";
import {
  addEditLine,
  editLinesChanged,
  editLinesSubtotal,
  editRequestItems,
  linesFromOrder,
  removeEditLine,
  setEditLineQuantity,
  type EditLine,
} from "@/lib/edit-order";
import { useEditOrderItems, useOrderEditPreview } from "@/lib/edit-order-api";
import { useNewOrderMenu } from "@/lib/new-order-api";
import { ApiError, useMyRestaurant } from "@/lib/restaurant";
import { useScrollLock } from "@/lib/use-scroll-lock";
import { cn } from "@/lib/utils";

/** Wait after the last change before asking the API for the new totals. */
const PREVIEW_DEBOUNCE_MS = 300;

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof ApiError
    ? error.code === "CONCURRENT_MODIFICATION"
      ? "Alguien cambió este pedido mientras lo editabas. Cerrá y volvé a abrirlo."
      : error.message
    : fallback;

/**
 * "Editar productos" (change 22): the order's lines keep their price and change quantity, new products
 * come from the catalog at today's price. The API computes the totals; a paid order confirms the cash
 * moves in "Ajustar caja" before saving.
 */
export function EditOrderItemsDialog({ order, onClose }: { order: OrderDetail; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { data: restaurant } = useMyRestaurant();
  const menu = useNewOrderMenu(restaurant?.slug ?? null);
  const save = useEditOrderItems(order.id);

  const [lines, setLines] = useState<EditLine[]>(() => linesFromOrder(order));
  const [splitMethod, setSplitMethod] = useState<"cash" | "transfer">("cash");
  const [shippingPesos, setShippingPesos] = useState("");
  const [search, setSearch] = useState("");
  const [productDialog, setProductDialog] = useState<PublicMenuProduct | null>(null);
  const [lineError, setLineError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmRemoveCoupon, setConfirmRemoveCoupon] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  useScrollLock();

  const showShippingInput = order.fulfillment === "delivery" && order.deliveryFeePending;
  const trimmedShipping = shippingPesos.trim();
  const parsedShipping =
    showShippingInput && trimmedShipping !== ""
      ? /^\d+$/.test(trimmedShipping)
        ? Number(trimmedShipping) * 100
        : NaN
      : undefined;
  const shippingError =
    parsedShipping !== undefined && (!Number.isFinite(parsedShipping) || parsedShipping > MAX_MONEY_CENTS)
      ? "Ingresá un monto entero en pesos (hasta $1.000.000)"
      : null;
  const shippingCents = shippingError ? undefined : parsedShipping;

  const changed = editLinesChanged(order, lines) || shippingCents !== undefined;
  const request: EditOrderItemsRequest | null = useMemo(
    () =>
      changed && !shippingError && lines.length > 0
        ? {
            items: editRequestItems(lines),
            expectedUpdatedAt: order.updatedAt,
            ...(order.paymentMethod === "split" ? { splitDifferenceMethod: splitMethod } : {}),
            ...(shippingCents !== undefined ? { shippingCents } : {}),
          }
        : null,
    [changed, shippingError, lines, order.updatedAt, order.paymentMethod, splitMethod, shippingCents],
  );
  const [debounced, setDebounced] = useState(request);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(request), PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [request]);
  const preview = useOrderEditPreview(order.id, debounced);
  const settled = debounced === request && !preview.isFetching;
  const summary = settled && preview.isSuccess ? preview.data : null;

  const groups = menu.data
    ? [...(menu.data.featured ? [menu.data.featured] : []), ...menu.data.categories]
        .map((group) => ({
          name: group.name,
          products: group.products.filter((product) =>
            product.name.toLowerCase().includes(search.trim().toLowerCase()),
          ),
        }))
        .filter((group) => group.products.length > 0)
    : [];

  const addonGroups = menu.data?.restaurant.addonGroups ?? [];
  const addonGroupsById = new Map(addonGroups.map((g) => [g.id, g]));
  const groupsFor = (product: PublicMenuProduct) =>
    (product.addonGroupIds ?? [])
      .map((id) => addonGroupsById.get(id))
      .filter((g): g is NonNullable<typeof g> => g !== undefined);

  function addProduct(product: PublicMenuProduct, selection: ManualProductSelection, quantity: number) {
    const result = addEditLine(lines, product, selection, quantity, addonGroups);
    if (!result.ok) setLineError(result.message);
    else {
      setLineError(null);
      setLines(result.lines);
    }
  }

  function handleProductClick(product: PublicMenuProduct) {
    if (!product.available) return;
    if (product.variants.length > 0 || groupsFor(product).length > 0) setProductDialog(product);
    else addProduct(product, { variantId: null, addons: [], notes: null }, 1);
  }

  async function submit(removeCoupon = false) {
    if (!request || !summary) return;
    setSaveError(null);
    try {
      const updated = await save.mutateAsync({
        ...request,
        expectedTotalCents: summary.totalCents,
        ...(removeCoupon ? { removeCoupon: true } : {}),
      });
      toast.success(`Pedido N°${updated.number} actualizado`);
      onClose();
    } catch (error) {
      setConfirming(false);
      setConfirmRemoveCoupon(false);
      setSaveError(errorMessage(error, "No pudimos guardar los cambios. Probá de nuevo."));
    }
  }

  const previewError = settled && preview.isError ? errorMessage(preview.error, "No pudimos calcular el total.") : null;
  const canSave = changed && lines.length > 0 && summary !== null && !save.isPending;

  const backdropClose = useBackdropClose(onClose);
  return (
    <>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        onClose={onClose}
        {...backdropClose}
        className="fixed inset-0 m-auto h-fit max-h-[92vh] w-full max-w-[920px] overflow-y-auto rounded-2xl border border-line bg-white p-5 text-ink shadow-2xl backdrop:bg-black/40 open:block sm:p-6"
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-start justify-between gap-4 border-b border-line pb-3">
            <h2 id={titleId} className="m-0 font-display text-xl font-extrabold">
              Editar productos · Pedido N°{order.number}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar"
              className="inline-flex size-9 cursor-pointer items-center justify-center rounded-lg border border-line text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-primary"
            >
              ✕
            </button>
          </div>

          <div className="grid gap-5 md:grid-cols-[1fr_340px]">
            <section className="flex min-w-0 flex-col gap-3" aria-label="Catálogo">
              <Input
                aria-label="Buscar producto"
                placeholder="Buscar producto"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                autoComplete="off"
              />
              {menu.isError ? (
                <QueryError message="No pudimos cargar el catálogo." onRetry={() => void menu.refetch()} />
              ) : !menu.data ? (
                <SkeletonList label="Cargando catálogo" rows={6} />
              ) : groups.length === 0 ? (
                <p className="m-0 py-6 text-center text-sm text-muted">No hay productos con ese nombre.</p>
              ) : (
                groups.map((group) => (
                  <div key={group.name} className="flex flex-col gap-2">
                    <h3 className="m-0 text-xs font-bold text-muted">{group.name}</h3>
                    <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2">
                      {group.products.map((product) => (
                        <li key={product.id}>
                          <button
                            type="button"
                            disabled={!product.available}
                            onClick={() => handleProductClick(product)}
                            className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-line bg-white px-3.5 py-2 text-left transition hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate text-sm font-semibold">{product.name}</span>
                              {!product.available && <span className="text-xs font-bold text-danger">Agotado</span>}
                            </span>
                            <span className="shrink-0 text-sm font-bold">
                              {(() => {
                                const p = displayPriceCents(product);
                                return p.fromPrice ? `desde ${formatArs(p.priceCents)}` : formatArs(p.priceCents);
                              })()}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))
              )}
            </section>

            <aside className="flex flex-col gap-3 md:sticky md:top-0 md:self-start" aria-label="Pedido">
              <h3 className="m-0 text-base font-extrabold">Pedido</h3>
              {lineError && <Notice tone="error">{lineError}</Notice>}
              {lines.length === 0 ? (
                <p className="m-0 text-sm text-danger">El pedido tiene que tener al menos un producto.</p>
              ) : (
                <ul className="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line p-0 px-3">
                  {lines.map((line) => (
                    <li key={line.key} className="flex flex-col gap-1 py-2 text-sm">
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-semibold">
                          {line.name}
                          {line.kind === "new" && (
                            <span className="ml-1.5 rounded bg-primary-soft px-1.5 py-0.5 text-[11px] font-bold text-primary">
                              Nuevo
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 font-bold">{formatArs(line.unitPriceCents * line.quantity)}</span>
                      </div>
                      {line.detail && <span className="text-xs text-muted">{line.detail}</span>}
                      <div className="flex items-center gap-2">
                        <span className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-label={`Restar una unidad de ${line.name}`}
                            disabled={line.quantity <= 1}
                            onClick={() => setLines(setEditLineQuantity(lines, line.key, line.quantity - 1))}
                            className="size-9 cursor-pointer rounded-lg border border-line text-lg leading-none disabled:opacity-50"
                          >
                            −
                          </button>
                          <span className="w-6 text-center text-xs font-bold">{line.quantity}</span>
                          <button
                            type="button"
                            aria-label={`Sumar una unidad de ${line.name}`}
                            disabled={line.quantity >= MAX_LINE_QUANTITY}
                            onClick={() => setLines(setEditLineQuantity(lines, line.key, line.quantity + 1))}
                            className="size-9 cursor-pointer rounded-lg border border-line text-lg leading-none disabled:opacity-50"
                          >
                            +
                          </button>
                        </span>
                        <button
                          type="button"
                          onClick={() => setLines(removeEditLine(lines, line.key))}
                          className="min-h-9 cursor-pointer rounded-lg px-2 text-xs font-bold text-danger hover:bg-danger/10 focus-visible:outline-2 focus-visible:outline-primary"
                        >
                          Quitar
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              {order.paymentMethod === "split" && (
                <fieldset className="flex flex-col gap-1.5 border-0 p-0">
                  <legend className="mb-1 text-xs font-bold text-muted">La diferencia se cobra en</legend>
                  <div className="flex gap-2">
                    {(["cash", "transfer"] as const).map((option) => (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={splitMethod === option}
                        onClick={() => setSplitMethod(option)}
                        className={cn(
                          "min-h-10 flex-1 cursor-pointer rounded-xl border px-3 text-sm font-bold",
                          splitMethod === option ? "border-primary bg-primary-soft" : "border-line bg-white",
                        )}
                      >
                        {option === "cash" ? "Efectivo" : "Transferencia"}
                      </button>
                    ))}
                  </div>
                </fieldset>
              )}

              {showShippingInput && (
                <div className="flex flex-col gap-1.5 rounded-xl border border-warning/40 bg-warning/5 p-3">
                  <label htmlFor="edit-order-shipping" className="text-xs font-bold text-ink">
                    Costo de envío (pesos)
                  </label>
                  <Input
                    id="edit-order-shipping"
                    type="text"
                    inputMode="numeric"
                    placeholder="Ej: 1500 (o 0 si es gratis)"
                    value={shippingPesos}
                    onChange={(event) => setShippingPesos(event.target.value)}
                    autoComplete="off"
                  />
                  {shippingError ? (
                    <span className="text-xs font-semibold text-danger">{shippingError}</span>
                  ) : (
                    <span className="text-xs text-muted">
                      Al guardar el costo de envío, el pedido deja de mostrarse como &ldquo;Envío a confirmar&rdquo;.
                    </span>
                  )}
                </div>
              )}

              <EditTotals order={order} summary={summary} pendingSubtotal={editLinesSubtotal(lines)} changed={changed} />
              {summary?.couponRemoved && (
                <Notice tone="warning">
                  El cupón <strong>{summary.couponRemoved.code}</strong> deja de aplicar: {summary.couponRemoved.message}
                </Notice>
              )}
              {previewError && <Notice tone="error">{previewError}</Notice>}
              {saveError && <Notice tone="error">{saveError}</Notice>}

              <Button
                type="button"
                disabled={!canSave}
                loading={save.isPending}
                onClick={() => {
                  if (summary?.couponRemoved) {
                    setConfirmRemoveCoupon(true);
                  } else if (summary?.paid) {
                    setConfirming(true);
                  } else {
                    void submit(false);
                  }
                }}
                className="min-h-12 w-full text-sm font-bold"
              >
                {save.isPending ? "Guardando…" : "Guardar cambios"}
              </Button>
              <Button type="button" variant="ghost" onClick={onClose} className="min-h-11 w-full text-sm">
                Cancelar
              </Button>
            </aside>
          </div>
        </div>
      </dialog>

      {productDialog && (
        <ManualProductDialog
          product={productDialog}
          addonGroups={groupsFor(productDialog)}
          initialQuantity={1}
          onConfirm={(selection, quantity) => {
            addProduct(productDialog, selection, quantity);
            setProductDialog(null);
          }}
          onClose={() => setProductDialog(null)}
        />
      )}

      {confirmRemoveCoupon && summary?.couponRemoved && (
        <CouponRemovedDialog
          code={summary.couponRemoved.code}
          message={summary.couponRemoved.message}
          previousTotalCents={summary.previousTotalCents}
          newTotalCents={summary.totalCents}
          saving={save.isPending}
          onConfirm={() => {
            if (summary.paid) {
              setConfirmRemoveCoupon(false);
              setConfirming(true);
            } else {
              void submit(true);
            }
          }}
          onClose={() => setConfirmRemoveCoupon(false)}
        />
      )}

      {confirming && summary && (
        <AdjustCashDialog
          number={order.number}
          summary={summary}
          saving={save.isPending}
          onConfirm={() => void submit(Boolean(summary.couponRemoved))}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}

function EditTotals({
  order,
  summary,
  pendingSubtotal,
  changed,
}: {
  order: OrderDetail;
  summary: OrderEditPreview | null;
  pendingSubtotal: number;
  changed: boolean;
}) {
  const rows: [string, number][] = summary
    ? [
        ["Productos", summary.subtotalCents],
        ...(order.fulfillment === "delivery" ? ([["Envío", summary.shippingCents]] as [string, number][]) : []),
        ...(summary.tipCents > 0 ? ([["Propina", summary.tipCents]] as [string, number][]) : []),
      ]
    : [["Productos", pendingSubtotal]];
  // Untouched, the order keeps the discount it already has; while recalculating there is none to show yet.
  const discount = summary ?? (changed ? null : order);
  return (
    <dl className="m-0 flex flex-col gap-1 rounded-xl bg-bg/60 p-3 text-sm">
      {rows.map(([label, cents]) => (
        <div key={label} className="flex justify-between">
          <dt className="text-muted">{label}</dt>
          <dd className="m-0">{formatArs(cents)}</dd>
        </div>
      ))}
      {discount && discount.discountCents > 0 && (
        <div className="flex justify-between text-emerald-700">
          <dt>{discount.couponCode ? `Descuento (${discount.couponCode})` : "Descuento"}</dt>
          <dd className="m-0">−{formatArs(discount.discountCents)}</dd>
        </div>
      )}
      <div className="flex justify-between">
        <dt className="text-muted">Total anterior</dt>
        <dd className="m-0">{formatArs(order.totalCents)}</dd>
      </div>
      <div className="flex justify-between text-base font-extrabold">
        <dt>Total nuevo</dt>
        <dd className="m-0" aria-live="polite">
          {summary ? formatArs(summary.totalCents) : changed ? "Calculando…" : formatArs(order.totalCents)}
        </dd>
      </div>
      {summary && summary.differenceCents !== 0 && <DifferenceRow cents={summary.differenceCents} />}
    </dl>
  );
}

function DifferenceRow({ cents }: { cents: number }) {
  return (
    <div className={cn("flex justify-between font-bold", cents > 0 ? "text-ink" : "text-danger")}>
      <dt>{cents > 0 ? "A cobrar al cliente" : "A devolver al cliente"}</dt>
      <dd className="m-0">{formatArs(Math.abs(cents))}</dd>
    </div>
  );
}

/** "Ajustar caja": the paid order's cash moves, confirmed before saving. */
function AdjustCashDialog({
  number,
  summary,
  saving,
  onConfirm,
  onClose,
}: {
  number: number;
  summary: OrderEditPreview;
  saving: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const backdropClose = useBackdropClose(onClose);
  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={onClose}
      {...backdropClose}
      className="fixed inset-0 m-auto h-fit w-full max-w-[460px] rounded-2xl border border-line bg-white p-5 text-ink shadow-2xl backdrop:bg-black/40 open:block sm:p-6"
    >
      <div className="flex flex-col gap-4">
        <h2 id={titleId} className="m-0 font-display text-xl font-extrabold">
          Ajustar caja
        </h2>
        <p className="m-0 text-sm text-muted">
          El pedido N°{number} ya está pagado. Al guardar se hacen estos cambios:
        </p>
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {summary.cashChanges.map((change) => (
            <li key={change.label} className="flex flex-col gap-0.5 rounded-xl border border-line p-3 text-sm">
              <span className="font-semibold">{change.label}</span>
              <span>
                {formatArs(change.fromCents)} → <strong>{formatArs(change.toCents)}</strong>
              </span>
            </li>
          ))}
          {summary.cashNote && (
            <li className="rounded-xl border border-line bg-bg/60 p-3 text-sm">{summary.cashNote}</li>
          )}
          <li className="rounded-xl border border-line p-3 text-sm">
            Total del pedido: {formatArs(summary.previousTotalCents)} → <strong>{formatArs(summary.totalCents)}</strong>
            {summary.differenceCents !== 0 && (
              <span className="block font-bold">
                {summary.differenceCents > 0 ? "A cobrar al cliente: " : "A devolver al cliente: "}
                {formatArs(Math.abs(summary.differenceCents))}
              </span>
            )}
          </li>
        </ul>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={onClose} className="min-h-11 flex-1 text-sm font-bold">
            Volver
          </Button>
          <Button type="button" disabled={saving} loading={saving} onClick={onConfirm} className="min-h-11 flex-1 text-sm font-bold">
            {saving ? "Guardando…" : "Ajustar caja y guardar"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}

function CouponRemovedDialog({
  code,
  message,
  previousTotalCents,
  newTotalCents,
  saving,
  onConfirm,
  onClose,
}: {
  code: string;
  message: string;
  previousTotalCents: number;
  newTotalCents: number;
  saving: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const backdropClose = useBackdropClose(onClose);
  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={onClose}
      {...backdropClose}
      className="fixed inset-0 m-auto h-fit w-full max-w-[440px] rounded-2xl border border-line bg-white p-5 text-ink shadow-2xl backdrop:bg-black/40 open:block sm:p-6"
    >
      <div className="flex flex-col gap-4">
        <h2 id={titleId} className="m-0 font-display text-xl font-extrabold">
          El cupón {code} deja de aplicar
        </h2>
        <p className="m-0 text-sm text-muted">{message}</p>
        <div className="rounded-xl border border-line bg-bg/60 p-3 text-sm">
          <div className="flex justify-between text-muted">
            <span>Total anterior</span>
            <span>{formatArs(previousTotalCents)}</span>
          </div>
          <div className="mt-1 flex justify-between font-extrabold text-ink">
            <span>Total sin cupón</span>
            <span>{formatArs(newTotalCents)}</span>
          </div>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={onClose} className="min-h-11 flex-1 text-sm font-bold">
            Seguir editando
          </Button>
          <Button type="button" disabled={saving} loading={saving} onClick={onConfirm} className="min-h-11 flex-1 text-sm font-bold">
            {saving ? "Guardando…" : "Guardar sin cupón"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
