import { useState } from "react";
import {
  anyLocalWhatsappFor,
  formatCustomerPhone,
  formatFullDateAr,
  type WhatsappIntegration,
  type WhatsappQrSession,
} from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SectionCard } from "@/components/SectionCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/restaurant";
import { useUseWhatsappAsLocal } from "@/lib/whatsapp";
import { useDisconnectWhatsappQr, useSetWhatsappQrAutoSend } from "@/lib/whatsapp-qr";
import { AutoSendRow, NoticeStats } from "./NoticeSettings";
import { WhatsappQrDialog } from "./WhatsappQrDialog";

const STATUS_BADGES = {
  connected: { tone: "success", label: "Conectado" },
  disconnected: { tone: "warning", label: "Desconectado" },
  restricted: { tone: "danger", label: "Restringido" },
} as const;

/** "WhatsApp por QR" in Integraciones: the local's phone linked like WhatsApp Web. */
export function WhatsappQrCard({ integration, canEdit }: { integration: WhatsappIntegration; canEdit: boolean }) {
  const { qrSession, connection, localWhatsapp, stats } = integration;
  const [dialog, setDialog] = useState<"switch" | "link" | "disconnect" | null>(null);
  const [justConnected, setJustConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoSend = useSetWhatsappQrAutoSend();
  const disconnect = useDisconnectWhatsappQr();
  const useAsLocal = useUseWhatsappAsLocal();
  const pending = autoSend.isPending || disconnect.isPending || useAsLocal.isPending;
  // `linking` never worked yet: for the local it is simply not connected.
  const session = qrSession && qrSession.status !== "linking" ? qrSession : null;

  const onError = (err: unknown) =>
    setError(err instanceof ApiError ? err.message : "No pudimos guardar el cambio. Probá de nuevo.");
  function connect() {
    setError(null);
    setJustConnected(false);
    setDialog(connection?.status === "connected" ? "switch" : "link");
  }

  return (
    <SectionCard
      title="WhatsApp por QR"
      description="Conectá el WhatsApp que ya usás en el local, escaneando un código como en WhatsApp Web."
    >
      {error && <Notice tone="error">{error}</Notice>}
      {session ? (
        <>
          <ConnectedNumber session={session} />
          {session.status !== "connected" && (
            <Notice tone="warning">{session.statusDetail ?? "Volvé a conectar el número."}</Notice>
          )}
          {justConnected && session.status === "connected" && (
            <Notice tone="success">¡Listo! Los avisos ya salen de este número cuando cambiás el estado de un pedido.</Notice>
          )}
          {session.status === "connected" && session.phone && anyLocalWhatsappFor(session.phone) !== localWhatsapp && (
            <div className="flex flex-col gap-3 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning">
              <span>
                Tus clientes te mandan el pedido al {formatCustomerPhone(localWhatsapp)}, pero los avisos salen de otro
                número. Para que lleguen solos, tiene que ser el mismo.
              </span>
              {canEdit && (
                <Button
                  type="button"
                  disabled={pending}
                  loading={useAsLocal.isPending}
                  onClick={() => useAsLocal.mutate(undefined, { onError })}
                  className="min-h-11 self-start px-5 text-sm font-bold"
                >
                  Usar el {formatCustomerPhone(session.phone)}
                </Button>
              )}
            </div>
          )}
          <AutoSendRow
            checked={session.autoSend}
            disabled={!canEdit || pending}
            onChange={(checked) => {
              setError(null);
              autoSend.mutate(checked, { onError });
            }}
          />
          <NoticeStats stats={stats} />
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              {session.status !== "connected" && (
                <Button type="button" disabled={pending} onClick={connect} className="min-h-11 px-4 text-sm font-bold">
                  Volver a conectar
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => setDialog("disconnect")}
                className="min-h-11 px-4 text-sm font-bold text-danger"
              >
                Desconectar
              </Button>
            </div>
          )}
        </>
      ) : canEdit ? (
        <Button type="button" onClick={connect} className="min-h-11 self-start px-5 text-sm font-bold">
          Conectar por QR
        </Button>
      ) : (
        <p className="m-0 text-sm text-muted">Pedile al dueño o a un usuario con permiso que conecte el número.</p>
      )}

      {dialog === "switch" && (
        <ConfirmDialog
          title="Cambiar a WhatsApp por QR"
          confirmLabel="Continuar"
          onConfirm={() => setDialog("link")}
          onCancel={() => setDialog(null)}
        >
          Hoy los avisos salen por WhatsApp Business. Siguen saliendo por ahí hasta que el QR funcione, y recién entonces
          se desconecta. Los textos y el historial se conservan.
        </ConfirmDialog>
      )}
      {dialog === "link" && (
        <WhatsappQrDialog
          onClose={() => setDialog(null)}
          onConnected={() => {
            setDialog(null);
            setJustConnected(true);
          }}
        />
      )}
      {dialog === "disconnect" && (
        <ConfirmDialog
          title="Desconectar WhatsApp"
          confirmLabel="Desconectar"
          danger
          pending={disconnect.isPending}
          error={error}
          onConfirm={() => disconnect.mutate(undefined, { onError, onSuccess: () => setDialog(null) })}
          onCancel={() => setDialog(null)}
        >
          Los avisos dejan de salir solos y cada pedido te muestra &quot;Avisar&quot; para mandarlos a mano. Sale Comanda
          también desaparece de los dispositivos vinculados del celular.
        </ConfirmDialog>
      )}
    </SectionCard>
  );
}

function ConnectedNumber({ session }: { session: WhatsappQrSession }) {
  const badge = STATUS_BADGES[session.status as keyof typeof STATUS_BADGES];
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl bg-bg px-4 py-3">
      <div className="flex min-w-0 flex-col">
        <span className="font-bold text-ink">{session.phone ? formatCustomerPhone(session.phone) : "WhatsApp"}</span>
        {session.connectedAt !== null && (
          <span className="text-sm text-muted">Conectado desde el {formatFullDateAr(new Date(session.connectedAt))}</span>
        )}
      </div>
      <Badge tone={badge.tone}>{badge.label}</Badge>
    </div>
  );
}
