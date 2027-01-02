import { useState } from "react";
import { useSearchParams } from "react-router";
import { anyLocalWhatsappFor, formatCustomerPhone, localWhatsappFor, type WhatsappConnection } from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Modal } from "@/components/Modal";
import { AutoSendRow, NoticeStats } from "@/components/integrations/NoticeSettings";
import { WhatsappQrCard } from "@/components/integrations/WhatsappQrCard";
import { QueryError } from "@/components/QueryError";
import { SectionCard } from "@/components/SectionCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SkeletonList } from "@/components/ui/skeleton";
import { useAccess } from "@/lib/access";
import { META_APP_ID, META_ES_CONFIG_ID } from "@/lib/config";
import { ApiError } from "@/lib/restaurant";
import {
  useConnectWhatsapp,
  useDisconnectWhatsapp,
  useSetWhatsappAutoSend,
  useUseWhatsappAsLocal,
  useWhatsappIntegration,
} from "@/lib/whatsapp";
import { startWhatsappSignup } from "@/lib/whatsapp-sdk";
import { useDocumentTitle } from "@/lib/use-document-title";
import { cn } from "@/lib/utils";

const CATEGORIES = [
  { id: "todas", label: "Todas" },
  { id: "mensajeria", label: "Mensajería" },
  { id: "delivery", label: "Apps de delivery" },
] as const;
type Category = (typeof CATEGORIES)[number]["id"];

const CONNECTION_MESSAGES = {
  unavailable: "WhatsApp no está disponible en este entorno.",
  connectFailed: "No pudimos conectar WhatsApp. Probá de nuevo.",
  disconnectFailed: "No pudimos desconectar WhatsApp. Probá de nuevo.",
  switchFailed: "No pudimos guardar el interruptor. Probá de nuevo.",
  useAsLocalFailed: "No pudimos cambiar el WhatsApp del local. Probá de nuevo.",
} as const;

/** "Integraciones": connect the local's own WhatsApp, through Meta or by QR (one at a time). */
export function IntegrationsPage() {
  useDocumentTitle("Integraciones");
  const { can } = useAccess();
  const canEdit = can("integrations.edit");
  // In the URL (`?categoria=`) so a reload or a shared link keeps the tab.
  const [searchParams, setSearchParams] = useSearchParams();
  const category: Category = CATEGORIES.find(({ id }) => id === searchParams.get("categoria"))?.id ?? "todas";
  const shows = (id: Category) => category === "todas" || category === id;
  const integration = useWhatsappIntegration();
  const connectMutation = useConnectWhatsapp();
  const autoSendMutation = useSetWhatsappAutoSend();
  const disconnectMutation = useDisconnectWhatsapp();
  const useAsLocalMutation = useUseWhatsappAsLocal();
  const [connecting, setConnecting] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The popup right after connecting: whether notices already reach customers. */
  const [connectedPopup, setConnectedPopup] = useState<"match" | "mismatch" | null>(null);

  const unavailableByBuild = !META_APP_ID || !META_ES_CONFIG_ID;
  const unavailableByApi =
    integration.data?.metaAvailable === false ||
    (integration.error instanceof ApiError && integration.error.code === "WHATSAPP_UNAVAILABLE");
  const connection = integration.data?.connection ?? null;
  const stats = integration.data?.stats ?? { sent: 0, free: 0, failed: 0 };
  // A disconnected row is still stored (token cleared); `error` keeps the link and shows the reason.
  const showConnection = connection?.status === "connected" || connection?.status === "error";

  async function handleConnect() {
    if (unavailableByBuild) return;
    setConnecting(true);
    setError(null);
    try {
      const result = await startWhatsappSignup(META_APP_ID, META_ES_CONFIG_ID);
      await connectMutation.mutateAsync(result);
      const fresh = (await integration.refetch()).data;
      if (fresh?.connection) {
        setConnectedPopup(numbersMatch(fresh.connection.displayPhone, fresh.localWhatsapp) ? "match" : "mismatch");
      }
    } catch (err: unknown) {
      // The API's Spanish reason (number already in another local) or the signup's own ("Cancelaste…");
      // a network failure keeps the generic text.
      const reason = err instanceof ApiError || err?.constructor === Error ? (err as Error).message : "";
      setError(reason || CONNECTION_MESSAGES.connectFailed);
    } finally {
      setConnecting(false);
    }
  }

  /** The QR keeps working until Meta does, but the person has to know it will be replaced. */
  function requestConnect() {
    if (integration.data?.qrSession?.status === "connected") setConfirmSwitch(true);
    else void handleConnect();
  }

  async function handleAutoSend(autoSend: boolean) {
    setError(null);
    try {
      await autoSendMutation.mutateAsync(autoSend);
    } catch {
      setError(CONNECTION_MESSAGES.switchFailed);
    }
  }

  async function handleUseAsLocal() {
    setError(null);
    try {
      await useAsLocalMutation.mutateAsync();
      setConnectedPopup("match");
    } catch (err: unknown) {
      setConnectedPopup(null);
      setError(err instanceof ApiError ? err.message : CONNECTION_MESSAGES.useAsLocalFailed);
    }
  }

  async function handleDisconnect() {
    setError(null);
    try {
      await disconnectMutation.mutateAsync();
      setConfirmDisconnect(false);
    } catch {
      setError(CONNECTION_MESSAGES.disconnectFailed);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-[900px] flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 font-display text-[28px] font-extrabold sm:text-[32px]">Integraciones</h1>
        <span className="text-sm text-muted">Conectá las herramientas del local con Sale Comanda.</span>
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      <div role="group" aria-label="Tipo de integración" className="flex flex-wrap gap-2">
        {CATEGORIES.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={category === id}
            onClick={() => setSearchParams(id === "todas" ? {} : { categoria: id }, { replace: true })}
            className={cn(
              "min-h-11 cursor-pointer rounded-xl border px-4 text-sm font-bold focus-visible:outline-2 focus-visible:outline-primary",
              category === id ? "border-primary bg-primary-soft text-ink" : "border-line bg-white text-muted hover:text-ink",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {shows("mensajeria") && (
        <SectionCard
          title="WhatsApp Business (oficial)"
          description="Avisá a tus clientes cuando cambia el estado del pedido."
          action={<Badge tone="success" size="md">Recomendado</Badge>}
        >
          {unavailableByBuild || unavailableByApi ? (
            <Notice tone="warning">{CONNECTION_MESSAGES.unavailable}</Notice>
          ) : integration.isLoading ? (
            <SkeletonList label="Cargando WhatsApp" rows={2} />
          ) : integration.isError ? (
            <QueryError
              message="No pudimos cargar WhatsApp."
              onRetry={() => void integration.refetch()}
              retrying={integration.isRefetching}
            />
          ) : showConnection && connection ? (
            <ConnectedCard
              connection={connection}
              localWhatsapp={integration.data?.localWhatsapp ?? ""}
              onUseAsLocal={() => void handleUseAsLocal()}
              usingAsLocal={useAsLocalMutation.isPending}
              stats={stats}
              canEdit={canEdit}
              onAutoSend={(checked) => void handleAutoSend(checked)}
              onDisconnect={() => setConfirmDisconnect(true)}
              onReconnect={requestConnect}
              reconnecting={connecting}
              pending={autoSendMutation.isPending || disconnectMutation.isPending}
            />
          ) : (
            <NotConnectedCard canEdit={canEdit} connecting={connecting} onConnect={requestConnect} />
          )}
        </SectionCard>
      )}

      {shows("mensajeria") && integration.data?.qrAvailable && (
        <WhatsappQrCard integration={integration.data} canEdit={canEdit} />
      )}

      {shows("delivery") && (
        <section className="flex flex-col gap-2 rounded-2xl border border-line bg-white p-4 sm:p-6">
          <h2 className="m-0 font-display text-xl font-extrabold">Apps de delivery</h2>
          {["PedidosYa", "Rappi"].map((name) => (
            <div key={name} className="flex items-center justify-between gap-3 rounded-xl bg-bg px-4 py-3 text-sm text-muted">
              <span className="font-bold">{name}</span>
              <span>Próximamente</span>
            </div>
          ))}
        </section>
      )}

      {connectedPopup === "match" && connection && (
        <Modal title="¡Listo para mandar avisos!" size="sm" onClose={() => setConnectedPopup(null)}>
          <Notice tone="success">
            Tus clientes te mandan el pedido al {formatCustomerPhone(connection.displayPhone)} y los avisos salen de
            ese mismo número.
          </Notice>
          <p className="m-0 text-[15px] leading-normal text-ink">
            Cada vez que cambies el estado de un pedido, al cliente le llega el aviso por WhatsApp.
          </p>
          <Button type="button" onClick={() => setConnectedPopup(null)} className="min-h-12 self-end rounded-xl px-5 text-[15px]">
            Entendido
          </Button>
        </Modal>
      )}

      {connectedPopup === "mismatch" && connection && integration.data && (
        <Modal title="Falta un paso para que lleguen los avisos" size="sm" onClose={() => setConnectedPopup(null)}>
          <MismatchText connectedPhone={connection.displayPhone} localWhatsapp={integration.data.localWhatsapp} />
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={useAsLocalMutation.isPending}
              onClick={() => setConnectedPopup(null)}
              className="px-5"
            >
              Ahora no
            </Button>
            <Button
              type="button"
              disabled={useAsLocalMutation.isPending || !anyLocalWhatsappFor(connection.displayPhone)}
              loading={useAsLocalMutation.isPending}
              onClick={() => void handleUseAsLocal()}
              className="min-h-12 rounded-xl px-5 text-[15px]"
            >
              {useAsLocalMutation.isPending ? "Guardando…" : "Usar WhatsApp Business"}
            </Button>
          </div>
        </Modal>
      )}

      {confirmSwitch && (
        <ConfirmDialog
          title="Cambiar a WhatsApp Business"
          confirmLabel="Continuar"
          onConfirm={() => {
            setConfirmSwitch(false);
            void handleConnect();
          }}
          onCancel={() => setConfirmSwitch(false)}
        >
          Hoy los avisos salen por el QR. Siguen saliendo por ahí hasta que WhatsApp Business funcione, y recién entonces
          se desconecta. Los textos y el historial se conservan.
        </ConfirmDialog>
      )}

      {confirmDisconnect && connection && (
        <ConfirmDialog
          title="Desconectar WhatsApp"
          confirmLabel="Desconectar"
          danger
          pending={disconnectMutation.isPending}
          onConfirm={() => void handleDisconnect()}
          onCancel={() => setConfirmDisconnect(false)}
        >
          Los avisos automáticos dejan de salir y cada pedido te muestra &quot;Avisar&quot; para mandarlos a mano. El número y el historial de avisos quedan guardados.
        </ConfirmDialog>
      )}
    </div>
  );
}

function NotConnectedCard({
  canEdit,
  connecting,
  onConnect,
}: {
  canEdit: boolean;
  connecting: boolean;
  onConnect: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm text-muted">
        <li>Usá el número de WhatsApp Business del local, no uno compartido.</li>
        <li>Seguís usando WhatsApp Business en el celular: los mensajes también llegan ahí.</li>
        <li>
          Sale Comanda solo manda avisos gratis, cuando el cliente te escribió en las últimas 24 horas. Si Meta te pide
          un método de pago al conectar, tocá &quot;Omitir&quot;: solo hace falta si pasás los 1.000 mensajes por mes.
        </li>
      </ul>
      {canEdit ? (
        <Button
          type="button"
          disabled={connecting}
          loading={connecting}
          onClick={onConnect}
          className="min-h-11 self-start px-5 text-sm font-bold"
        >
          {connecting ? "Conectando…" : "Conectar con WhatsApp"}
        </Button>
      ) : (
        <p className="m-0 text-sm text-muted">Pedile al dueño o a un usuario con permiso que conecte el número.</p>
      )}
    </div>
  );
}

/** The local's WhatsApp a connected number stands for (Argentine numbers as `549…`). */
function numbersMatch(connectedPhone: string, localWhatsapp: string): boolean {
  return (localWhatsappFor(connectedPhone) ?? anyLocalWhatsappFor(connectedPhone)) === localWhatsapp;
}

/**
 * Why notices do not reach customers: they order to the local's WhatsApp, and Meta opens the free 24-hour
 * window only for the number the customer wrote to.
 */
function MismatchText({ connectedPhone, localWhatsapp }: { connectedPhone: string; localWhatsapp: string }) {
  const local = formatCustomerPhone(localWhatsapp);
  const connected = formatCustomerPhone(connectedPhone);
  return (
    <div className="flex flex-col gap-2 text-[15px] leading-normal text-ink">
      <p className="m-0">
        Tus clientes te mandan el pedido al <strong>{local}</strong>, pero los avisos salen del{" "}
        <strong>{connected}</strong>. WhatsApp solo deja mandarle avisos al cliente desde el número al que te escribió.
      </p>
      <p className="m-0">
        Con <strong>Usar WhatsApp Business</strong>, tu link de pedidos pasa a usar el {connected} y los avisos
        empiezan a llegar.
      </p>
      {!localWhatsappFor(connectedPhone) && (
        <p className="m-0 text-muted">Es un número de otro país: tus clientes le van a escribir a ese número.</p>
      )}
    </div>
  );
}

function NumbersMatchNotice({
  connectedPhone,
  localWhatsapp,
  canEdit,
  pending,
  onUseAsLocal,
}: {
  connectedPhone: string;
  localWhatsapp: string;
  canEdit: boolean;
  pending: boolean;
  onUseAsLocal: () => void;
}) {
  if (numbersMatch(connectedPhone, localWhatsapp)) {
    return (
      <Notice tone="success">
        Todo listo: tus clientes te mandan el pedido a este mismo número, así que cada vez que cambies el estado les
        llega el aviso por WhatsApp.
      </Notice>
    );
  }

  const local = formatCustomerPhone(localWhatsapp);
  const connected = formatCustomerPhone(connectedPhone);
  const usable = anyLocalWhatsappFor(connectedPhone) !== null;
  return (
    <div role="status" className="flex flex-col gap-3 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning">
      <div className="flex flex-col gap-1">
        <span className="font-bold">Los avisos no les van a llegar a tus clientes</span>
        <span>
          Tus clientes te mandan el pedido al {local}, pero los avisos salen del {connected}. WhatsApp solo deja
          mandarle avisos al cliente desde el número al que te escribió.
        </span>
      </div>
      {usable &&
        (canEdit ? (
          <div className="flex flex-col gap-1.5">
            <Button
              type="button"
              disabled={pending}
              loading={pending}
              onClick={onUseAsLocal}
              className="min-h-11 self-start px-5 text-sm font-bold"
            >
              {pending ? "Guardando…" : "Usar WhatsApp Business"}
            </Button>
            <span className="text-xs">
              Tu link de pedidos va a pasar a usar el {connected}.
              {!localWhatsappFor(connectedPhone) && " Es un número de otro país."}
            </span>
          </div>
        ) : (
          <span className="text-xs">Pedile al dueño o a un usuario con permiso que lo cambie.</span>
        ))}
    </div>
  );
}

function ConnectedCard({
  connection,
  localWhatsapp,
  onUseAsLocal,
  usingAsLocal,
  stats,
  canEdit,
  onAutoSend,
  onDisconnect,
  onReconnect,
  reconnecting,
  pending,
}: {
  connection: WhatsappConnection;
  localWhatsapp: string;
  onUseAsLocal: () => void;
  usingAsLocal: boolean;
  stats: { sent: number; free: number; failed: number };
  canEdit: boolean;
  onAutoSend: (checked: boolean) => void;
  onDisconnect: () => void;
  onReconnect: () => void;
  reconnecting: boolean;
  pending: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl bg-bg px-4 py-3">
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-bold text-ink">{connection.displayName || "WhatsApp Business"}</span>
          <span className="text-sm text-muted">+{connection.displayPhone}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={connection.status === "connected" ? "success" : "warning"}>
            {connection.status === "connected" ? "Conectado" : connection.status === "error" ? "Error" : "Desconectado"}
          </Badge>
          <Badge tone="subtle">
            Cuenta de Meta · {connection.businessVerified ? "verificada" : "pendiente"}
          </Badge>
        </div>
      </div>

      {connection.status === "connected" && localWhatsapp && (
        <NumbersMatchNotice
          connectedPhone={connection.displayPhone}
          localWhatsapp={localWhatsapp}
          canEdit={canEdit}
          pending={usingAsLocal || pending}
          onUseAsLocal={onUseAsLocal}
        />
      )}

      {connection.status === "error" && (
        <Notice tone="warning">
          {connection.statusDetail || "Meta informó un problema con la cuenta. Volvé a conectar el número."}
        </Notice>
      )}

      <AutoSendRow checked={connection.autoSend} disabled={!canEdit || pending} onChange={onAutoSend} />
      <NoticeStats stats={stats} />

      {canEdit && (
        <div className="flex flex-wrap gap-2">
          {connection.status === "error" && (
            <Button
              type="button"
              disabled={reconnecting || pending}
              loading={reconnecting}
              onClick={onReconnect}
              className="min-h-11 px-4 text-sm font-bold"
            >
              {reconnecting ? "Conectando…" : "Volver a conectar"}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onDisconnect}
            className="min-h-11 px-4 text-sm font-bold text-danger"
          >
            Desconectar
          </Button>
        </div>
      )}
    </div>
  );
}
