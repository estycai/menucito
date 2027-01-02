import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  COUPON_MESSAGE_MAX_LENGTH,
  COUPON_MESSAGE_VARIABLES,
  DEFAULT_COUPON_MESSAGE,
  addCalendarDays,
  couponMessageSchema,
  localDateKey,
  renderCouponMessage,
} from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { QueryError } from "@/components/QueryError";
import { Button } from "@/components/ui/button";
import { SkeletonCards } from "@/components/ui/skeleton";
import { useAccess } from "@/lib/access";
import { useBackdropClose } from "@/lib/backdrop-close";
import { couponMenuLink, useCouponMessage, useUpdateCouponMessage } from "@/lib/coupons";
import { ApiError, useMyRestaurant } from "@/lib/restaurant";
import { useScrollLock } from "@/lib/use-scroll-lock";

export function CouponMessageDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useScrollLock();
  const backdropClose = useBackdropClose(onClose);
  const { can } = useAccess();
  const canEdit = can("coupons.edit");
  const { data: restaurant } = useMyRestaurant();
  const query = useCouponMessage();
  const update = useUpdateCouponMessage();

  const [draft, setDraft] = useState<string | null>(null);
  const [sampleEndsAt] = useState(() => addCalendarDays(localDateKey(Date.now()), 30));
  const [error, setError] = useState<string | null>(null);

  const textRef = useRef<HTMLTextAreaElement>(null);

  /** Puts the variable where the cursor is. */
  function insertVariable(name: string) {
    const area = textRef.current;
    const token = `{${name}}`;
    const start = area?.selectionStart ?? text.length;
    const end = area?.selectionEnd ?? start;
    const next = text.slice(0, start) + token + text.slice(end);
    if (next.length > COUPON_MESSAGE_MAX_LENGTH) return;
    setDraft(next);
    requestAnimationFrame(() => {
      area?.focus();
      area?.setSelectionRange(start + token.length, start + token.length);
    });
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const text = draft ?? query.data?.message ?? DEFAULT_COUPON_MESSAGE;
  const preview = renderCouponMessage(text.trim() ? text : null, {
    customerName: "Martín Pérez",
    restaurantName: restaurant?.name ?? "Tu local",
    kind: "percent",
    value: 15,
    capCents: null,
    scope: "all",
    code: "MARTIN-4QX8",
    endsAt: sampleEndsAt,
    link: restaurant ? couponMenuLink(restaurant.slug, "MARTIN-4QX8") : "https://salecomanda.com/tu-local?cupon=MARTIN-4QX8",
  });

  async function handleSave() {
    setError(null);
    const parsed = couponMessageSchema.safeParse({ message: text.trim() ? text : null });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Mensaje inválido");
      return;
    }
    try {
      await update.mutateAsync(parsed.data.message);
      toast.success("Mensaje guardado");
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No pudimos guardar el mensaje.");
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="Mensaje de WhatsApp para cupones"
      onClose={onClose}
      {...backdropClose}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto border-0 bg-bg p-4 text-ink backdrop:bg-black/40 open:block sm:m-auto sm:h-fit sm:max-h-[90dvh] sm:w-[calc(100%-2rem)] sm:max-w-[640px] sm:rounded-2xl sm:border sm:border-line sm:p-6 sm:shadow-2xl"
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="m-0 font-display text-xl font-extrabold">Mensaje de WhatsApp</h2>
            <p className="m-0 mt-0.5 text-sm text-muted">
              Texto base para este local al ofrecer descuentos. Vacío usa el texto de fábrica.
            </p>
          </div>
          <Button type="button" variant="outline" onClick={onClose} aria-label="Cerrar" className="size-11 min-h-11 shrink-0 p-0">
            ✕
          </Button>
        </div>

        {error && <Notice tone="error">{error}</Notice>}

        {query.isLoading ? (
          <SkeletonCards label="Cargando mensaje" cards={1} fields={3} />
        ) : query.isError ? (
          <QueryError message="No pudimos cargar el mensaje." onRetry={() => void query.refetch()} />
        ) : (
          <>
            <div className="flex flex-col gap-2 rounded-2xl border border-line bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-muted">
                  Variables disponibles ({`{codigo}`} y {`{link}`} son obligatorias)
                </span>
                <span className="text-xs text-muted tabular-nums">
                  {text.length} / {COUPON_MESSAGE_MAX_LENGTH}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {COUPON_MESSAGE_VARIABLES.map((v) => (
                  <button
                    key={v}
                    type="button"
                    disabled={!canEdit}
                    onClick={() => insertVariable(v)}
                    className="cursor-pointer rounded-lg border border-line bg-bg px-2 py-1 font-mono text-xs font-bold text-ink hover:border-primary disabled:cursor-default disabled:opacity-60"
                  >
                    {`{${v}}`}
                  </button>
                ))}
              </div>
              <textarea
                ref={textRef}
                aria-label="Mensaje base"
                rows={8}
                disabled={!canEdit}
                maxLength={COUPON_MESSAGE_MAX_LENGTH}
                placeholder={DEFAULT_COUPON_MESSAGE}
                value={text}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setError(null);
                }}
                className="mt-1 w-full resize-y rounded-xl border border-line bg-bg/40 p-3 text-sm text-ink outline-none focus:border-primary disabled:opacity-70"
              />
              {canEdit && text !== DEFAULT_COUPON_MESSAGE && (
                <button
                  type="button"
                  onClick={() => setDraft(DEFAULT_COUPON_MESSAGE)}
                  className="self-start cursor-pointer text-xs font-bold text-link hover:underline"
                >
                  Restaurar texto de fábrica
                </button>
              )}
            </div>

            <div className="flex flex-col gap-1.5 rounded-2xl border border-line bg-white p-4">
              <span className="text-xs font-bold uppercase tracking-wide text-muted">Vista previa</span>
              <p className="m-0 whitespace-pre-wrap text-sm text-ink">{preview}</p>
            </div>

            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose} className="min-h-11 px-4 text-sm">
                Cerrar
              </Button>
              {canEdit && (
                <Button
                  type="button"
                  disabled={update.isPending}
                  loading={update.isPending}
                  onClick={() => void handleSave()}
                  className="min-h-11 px-5 text-sm font-bold"
                >
                  {update.isPending ? "Guardando…" : "Guardar"}
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
