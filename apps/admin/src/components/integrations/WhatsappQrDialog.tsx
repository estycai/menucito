import { useEffect, useState, type FormEvent } from "react";
import { WHATSAPP_QR_MESSAGES, normalizeArWhatsapp } from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { Modal } from "@/components/Modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/restaurant";
import { cn } from "@/lib/utils";
import {
  NEW_CODE_AFTER_MS,
  formatPairingCode,
  qrStep,
  useStartWhatsappQr,
  useWhatsappQrLinked,
  useWhatsappQrStatus,
} from "@/lib/whatsapp-qr";

type Mode = "qr" | "code";

/** Links the local's WhatsApp like WhatsApp Web: scanning a QR or typing a code in the phone. */
export function WhatsappQrDialog({ onClose, onConnected }: { onClose: () => void; onConnected: () => void }) {
  const [mode, setMode] = useState<Mode>("qr");
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [canAskAgain, setCanAskAgain] = useState(false);
  const { mutate: start, ...starting } = useStartWhatsappQr();
  const status = useWhatsappQrStatus(starting.isSuccess);
  const linked = useWhatsappQrLinked();

  const step = qrStep(starting.isSuccess ? status.data : undefined);
  const connected = step.kind === "connected";
  const code = step.kind === "code" ? step.code : null;

  // The first QR is asked as soon as the dialog opens; asking twice is harmless.
  useEffect(() => start(undefined), [start]);

  useEffect(() => {
    if (!connected) return;
    linked();
    onConnected();
    // Only when it becomes connected: the callbacks change on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  useEffect(() => {
    if (!code) return;
    const timer = setTimeout(() => setCanAskAgain(true), NEW_CODE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [code]);

  function changeMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    setPhoneError(null);
    if (next === "qr") start(undefined);
    else starting.reset();
  }

  function askCode(event?: FormEvent) {
    event?.preventDefault();
    const normalized = normalizeArWhatsapp(phone);
    setPhoneError(normalized ? null : WHATSAPP_QR_MESSAGES.invalidPhone);
    if (!normalized) return;
    setCanAskAgain(false);
    start(normalized);
  }

  const serverError = starting.error ?? status.error;
  const failure = serverError
    ? serverError instanceof ApiError
      ? serverError.message
      : WHATSAPP_QR_MESSAGES.serverDown
    : step.kind === "error"
      ? step.message
      : null;
  const asksPhone = mode === "code" && (starting.isIdle || (starting.isPending && !code) || failure !== null);

  return (
    <Modal title="Conectar WhatsApp por QR" onClose={onClose}>
      <div role="group" aria-label="Cómo conectar" className="flex rounded-xl bg-tab p-1">
        {(
          [
            ["qr", "Escanear QR"],
            ["code", "Usar código"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => changeMode(value)}
            className={cn(
              "min-h-11 flex-1 cursor-pointer rounded-lg px-4 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-primary",
              mode === value ? "bg-white text-ink shadow-sm" : "text-muted hover:text-ink",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div aria-live="polite" className="flex flex-col items-center gap-3">
        {failure && (
          <div className="w-full">
            <Notice tone="error">{failure}</Notice>
          </div>
        )}
        {mode === "qr" && failure && (
          <Button type="button" onClick={() => start(undefined)} className="min-h-11 px-5 text-sm font-bold">
            Generar otro QR
          </Button>
        )}
        {!failure && step.kind === "pairing" && <Waiting>Conectando… no cierres WhatsApp en el celular.</Waiting>}
        {!failure && mode === "qr" && step.kind === "waiting" && <Waiting>Generando el QR…</Waiting>}
        {!failure && mode === "qr" && step.kind === "qr" && (
          <img
            src={step.image}
            alt="Código QR para vincular WhatsApp"
            className="size-64 rounded-xl border border-line bg-white"
          />
        )}
        {!failure && mode === "code" && !asksPhone && step.kind === "waiting" && <Waiting>Pidiendo el código…</Waiting>}
        {!failure && mode === "code" && code && (
          <>
            <strong className="rounded-xl bg-bg px-6 py-4 font-mono text-3xl tracking-widest text-ink">
              {formatPairingCode(code)}
            </strong>
            <Button
              type="button"
              variant="outline"
              disabled={!canAskAgain || starting.isPending}
              loading={starting.isPending}
              onClick={() => askCode()}
              className="min-h-11 px-5 text-sm font-bold"
            >
              Generar otro código
            </Button>
          </>
        )}
      </div>

      {asksPhone && (
        <form onSubmit={askCode} noValidate className="flex flex-col gap-2">
          <label htmlFor="whatsapp-qr-phone" className="text-sm font-bold">
            Número de WhatsApp del local
          </label>
          <Input
            id="whatsapp-qr-phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="11 5555 1234"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            aria-invalid={phoneError !== null}
            aria-describedby={phoneError ? "whatsapp-qr-phone-error" : undefined}
          />
          {phoneError && (
            <span id="whatsapp-qr-phone-error" className="text-sm text-danger">
              {phoneError}
            </span>
          )}
          <Button type="submit" disabled={starting.isPending} loading={starting.isPending} className="min-h-11 self-start px-5 text-sm font-bold">
            {starting.isPending ? "Pidiendo…" : "Pedir código"}
          </Button>
        </form>
      )}

      <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5 text-[15px] leading-normal text-ink">
        <li>En el celular del local, abrí WhatsApp (no la cámara).</li>
        <li>
          Entrá a <strong>Ajustes → Dispositivos vinculados → Vincular un dispositivo</strong>.
        </li>
        <li>
          {mode === "qr"
            ? "Escaneá el QR y confirmá el dispositivo."
            : "Tocá “Vincular con el número de teléfono” y escribí el código."}
        </li>
      </ol>

      <div className="flex flex-col gap-2 text-[13px] leading-normal text-muted">
        <p className="m-0">El número que conectes pasa a ser el WhatsApp del local: tus clientes te piden ahí.</p>
        <p className="m-0">Dejá el celular con internet y usá WhatsApp normalmente.</p>
        <p className="m-0">
          Se conecta como WhatsApp Web. No es la conexión oficial, y WhatsApp puede restringir el número. Si preferís la
          oficial, usá WhatsApp Business.
        </p>
        <details>
          <summary className="cursor-pointer font-bold text-ink">Saber más</summary>
          <p className="mt-1.5 mb-0">
            La restricción puede ser temporal o permanente, y Sale Comanda no puede levantarla. Los avisos
            salen solos únicamente a clientes que aceptaron recibirlos.
          </p>
        </details>
      </div>
    </Modal>
  );
}

function Waiting({ children }: { children: string }) {
  return (
    <div className="flex h-64 w-full items-center justify-center rounded-xl bg-bg px-6 text-center text-muted">
      {children}
    </div>
  );
}
