import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  formatCustomerPhone,
  localDateKey,
  renderCouponMessage,
  whatsappManualUrl,
  type OfferCouponRecipient,
} from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { QueryError } from "@/components/QueryError";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { useBackdropClose } from "@/lib/backdrop-close";
import { couponMenuLink, useCouponMessage, useMarkCouponOpened } from "@/lib/coupons";
import { ApiError, useMyRestaurant } from "@/lib/restaurant";
import { navigateWhatsappWindow, reserveWhatsappWindow } from "@/lib/whatsapp";
import { useScrollLock } from "@/lib/use-scroll-lock";
import { cn } from "@/lib/utils";

function shortDay(ms: number): string {
  const [, month = "", day = ""] = localDateKey(ms).split("-");
  return `${day}/${month}`;
}

function recipientKey(r: Pick<OfferCouponRecipient, "couponId" | "customerId">): string {
  return `${r.couponId}:${r.customerId}`;
}

export interface SendCouponDialogProps {
  recipients: OfferCouponRecipient[];
  onClose: () => void;
}

/** "Enviar por WhatsApp" (spec 28b): recipient list, editable one-off message, synchronous wa.me handoff. */
export function SendCouponDialog({ recipients, onClose }: SendCouponDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useScrollLock();
  const backdropClose = useBackdropClose(onClose);
  const { data: restaurant } = useMyRestaurant();
  const messageQuery = useCouponMessage();
  const markOpened = useMarkCouponOpened();

  const [selectedKey, setSelectedKey] = useState<string>(() => (recipients[0] ? recipientKey(recipients[0]) : ""));
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [openedAtMap, setOpenedAtMap] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {};
    for (const r of recipients) {
      if (r.whatsappOpenedAt) initial[recipientKey(r)] = r.whatsappOpenedAt;
    }
    return initial;
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const selected = useMemo(
    () => recipients.find((r) => recipientKey(r) === selectedKey) ?? recipients[0] ?? null,
    [recipients, selectedKey],
  );

  const template = messageQuery.data?.message ?? null;

  function defaultTextFor(r: OfferCouponRecipient): string {
    const link = restaurant ? couponMenuLink(restaurant.slug, r.code) : "";
    return renderCouponMessage(template, {
      customerName: r.name,
      restaurantName: restaurant?.name ?? "nuestro local",
      kind: r.kind,
      value: r.value,
      capCents: r.capCents,
      scope: r.scope,
      code: r.code,
      endsAt: r.endsAt,
      link,
    });
  }

  const currentKey = selected ? recipientKey(selected) : "";
  const currentText = selected ? (drafts[currentKey] ?? defaultTextFor(selected)) : "";

  function handleOpenWhatsapp() {
    if (!selected || selected.whatsappOptOut) return;
    const url = whatsappManualUrl(selected.phone, currentText);
    // Reserved inside the click; a blocked window must not count as opened.
    if (!navigateWhatsappWindow(reserveWhatsappWindow(), url)) {
      toast.error("El navegador bloqueó la ventana de WhatsApp. Permití las ventanas emergentes y probá de nuevo.");
      return;
    }

    const key = recipientKey(selected);
    markOpened.mutate(
      { couponId: selected.couponId, customerId: selected.customerId },
      {
        onSuccess: (res) => {
          setOpenedAtMap((prev) => ({ ...prev, [key]: res.whatsappOpenedAt }));
        },
        onError: (err) => {
          toast.error(err instanceof ApiError ? err.message : "No pudimos registrar la apertura de WhatsApp.");
        },
      },
    );
  }

  const openedCount = recipients.filter((r) => !r.whatsappOptOut && Boolean(openedAtMap[recipientKey(r)])).length;
  const sendableCount = recipients.filter((r) => !r.whatsappOptOut).length;

  return (
    <dialog
      ref={dialogRef}
      aria-label="Enviar descuento por WhatsApp"
      onClose={onClose}
      {...backdropClose}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto border-0 bg-bg p-4 text-ink backdrop:bg-black/40 open:block sm:m-auto sm:h-fit sm:max-h-[90dvh] sm:w-[calc(100%-2rem)] sm:max-w-[820px] sm:rounded-2xl sm:border sm:border-line sm:p-6 sm:shadow-2xl"
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="m-0 font-display text-xl font-extrabold">Enviar por WhatsApp</h2>
            <p className="m-0 mt-0.5 text-sm text-muted">
              {sendableCount === 0
                ? "Ningún cliente seleccionado acepta mensajes."
                : `${openedCount} de ${sendableCount} ${sendableCount === 1 ? "chat abierto" : "chats abiertos"} · Se envía de a uno desde tu WhatsApp.`}
            </p>
          </div>
          <Button type="button" variant="outline" onClick={onClose} aria-label="Cerrar" className="size-11 min-h-11 shrink-0 p-0">
            ✕
          </Button>
        </div>

        <div className="grid gap-4 md:grid-cols-[260px_1fr]">
          {/* Recipient list */}
          <ul className="m-0 flex max-h-[240px] list-none flex-col gap-1.5 overflow-y-auto rounded-2xl border border-line bg-white p-2 md:max-h-[420px]">
            {recipients.map((r) => {
              const key = recipientKey(r);
              const active = key === currentKey;
              const openedAt = openedAtMap[key];
              return (
                <li key={key}>
                  <button
                    type="button"
                    onClick={() => setSelectedKey(key)}
                    className={cn(
                      "flex w-full cursor-pointer flex-col gap-1 rounded-xl border p-2.5 text-left transition-colors",
                      active ? "border-primary bg-primary-soft/60" : "border-transparent hover:bg-bg",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-bold text-ink">{r.name}</span>
                      <span className="shrink-0 font-mono text-xs font-bold text-muted">{r.code}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-muted">{formatCustomerPhone(r.phone)}</span>
                      {r.whatsappOptOut ? (
                        <Badge tone="danger">No quiere mensajes</Badge>
                      ) : openedAt ? (
                        <Badge tone="success">Abierto el {shortDay(openedAt)}</Badge>
                      ) : (
                        <Badge tone="subtle">Sin enviar</Badge>
                      )}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>

          {/* Selected recipient message pane */}
          <div className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4">
            {!selected ? (
              <p className="m-0 text-sm text-muted">Elegí un cliente de la lista.</p>
            ) : selected.whatsappOptOut ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-base font-bold text-ink">{selected.name}</span>
                  <span className="font-mono text-xs font-bold text-muted">{selected.code}</span>
                </div>
                <Notice tone="error">
                  {selected.name} pidió que no le escriban por WhatsApp. No se puede enviar el mensaje, pero el cupón{" "}
                  <strong>{selected.code}</strong> igual le funciona si pide con su teléfono.
                </Notice>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-base font-bold text-ink">{selected.name}</div>
                    <div className="text-xs text-muted">
                      {formatCustomerPhone(selected.phone)} · Cupón{" "}
                      <span className="font-mono font-bold text-ink">{selected.code}</span> ({selected.summary})
                    </div>
                  </div>
                  {openedAtMap[currentKey] ? (
                    <Badge tone="success">WhatsApp abierto el {shortDay(openedAtMap[currentKey]!)}</Badge>
                  ) : (
                    <Badge tone="subtle">Sin enviar</Badge>
                  )}
                </div>

                {selected.whatsappOptInAt === null && (
                  <Notice tone="warning">
                    Este cliente nunca dio permiso expreso para avisos por WhatsApp. Igual podés abrir el chat y
                    escribirle a mano.
                  </Notice>
                )}

                {messageQuery.isError && (
                  <QueryError message="No pudimos cargar tu mensaje." onRetry={() => void messageQuery.refetch()} />
                )}

                <label className="flex flex-col gap-1.5 text-xs font-bold text-muted">
                  Mensaje (los retoques valen solo para este envío)
                  {messageQuery.isLoading ? (
                    <SkeletonRegion label="Cargando tu mensaje">
                      <Skeleton className="h-40 rounded-xl" />
                    </SkeletonRegion>
                  ) : (
                    <textarea
                      rows={7}
                      value={currentText}
                      onChange={(e) => setDrafts((prev) => ({ ...prev, [currentKey]: e.target.value }))}
                      className="w-full resize-y rounded-xl border border-line bg-bg/40 p-3 text-sm font-normal text-ink outline-none focus:border-primary"
                    />
                  )}
                </label>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {drafts[currentKey] !== undefined ? (
                    <button
                      type="button"
                      onClick={() =>
                        setDrafts((prev) => {
                          const copy = { ...prev };
                          delete copy[currentKey];
                          return copy;
                        })
                      }
                      className="cursor-pointer text-xs font-bold text-link hover:underline"
                    >
                      Restaurar mensaje
                    </button>
                  ) : (
                    <span />
                  )}
                  <Button
                    type="button"
                    onClick={handleOpenWhatsapp}
                    disabled={!currentText.trim() || !messageQuery.data || !restaurant}
                    className="min-h-11 px-5 text-sm font-bold"
                  >
                    {openedAtMap[currentKey] ? "Volver a abrir WhatsApp" : "Abrir WhatsApp"}
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="flex justify-end">
          <Button type="button" variant="outline" onClick={onClose} className="min-h-11 px-5 text-sm font-bold">
            Listo
          </Button>
        </div>
      </div>
    </dialog>
  );
}
