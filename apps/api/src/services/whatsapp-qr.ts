import {
  anyLocalWhatsappFor,
  type WhatsappQrDisconnectReason,
  type WhatsappQrEvent,
  type WhatsappQrEventReply,
  type WhatsappQrLink,
  type WhatsappQrMessageRequest,
  type WhatsappQrSession,
  type WhatsappQrStartInput,
  type WhatsappQrStatus,
} from "@menucito/shared";
import type { WhatsappSessionRow } from "../db/schema";
import { UniqueViolationError, translatingUniqueViolations } from "../repositories/errors";
import { createWhatsappRepository, type WhatsappRepository } from "../repositories/whatsapp";
import { createWhatsappSessionsRepository, type WhatsappSessionsRepository } from "../repositories/whatsapp-sessions";
import {
  createWhatsappQrClient,
  whatsappQrServers,
  type WhatsappQrClient,
  type WhatsappQrServer,
} from "../whatsapp/qr-client";
import { WhatsappError, WhatsappQrFullError, WhatsappQrServerError, WhatsappQrUnavailableError } from "./errors";
import { whatsappIntegrationsFor } from "./integrations";
import { notificationsServiceFor, type NotificationsService } from "./notifications";
import { NOTICE_STATUS_RANK } from "./whatsapp-webhook";

/**
 * WhatsApp by QR (spec 29a, part 2). `apps/whatsapp` keeps the numbers open; this service decides who may link,
 * which server takes the local, and applies what the server reports.
 */

const LINKING_LIFETIME_MS = 10 * 60 * 1000;
const NEARLY_FULL = 0.8;

const DISCONNECT_DETAILS: Readonly<Record<WhatsappQrDisconnectReason, string>> = {
  network: "Se cortó la conexión con WhatsApp. Estamos intentando reconectar.",
  logged_out: "Se desvinculó el dispositivo desde el celular. Volvé a conectar para seguir mandando avisos.",
  replaced: "La sesión se abrió en otro lugar. Volvé a conectar.",
  refused: "WhatsApp cerró la sesión. Volvé a conectar.",
};
const RESTRICTED_DETAIL =
  "WhatsApp restringió este número. Mirá en el celular el motivo y hasta cuándo: Sale Comanda no puede levantarlo.";
const FAILED_DETAILS: Readonly<Record<string, string>> = {
  NOT_ON_WHATSAPP: "Ese teléfono no tiene WhatsApp.",
};

const IDLE_LINK: WhatsappQrLink = { state: "idle", qr: null, code: null, expiresAt: null, error: null };

export function toQrSession(row: WhatsappSessionRow | null): WhatsappQrSession | null {
  if (!row) return null;
  return {
    status: row.status as WhatsappQrSession["status"],
    phone: row.phone,
    statusDetail: row.statusDetail,
    autoSend: row.autoSend,
    connectedAt: row.connectedAt?.getTime() ?? null,
  };
}

export interface WhatsappQrDependencies {
  sessions: WhatsappSessionsRepository;
  notices: WhatsappRepository;
  bell: Pick<NotificationsService, "whatsappDisconnected" | "whatsappRestored" | "orderNoticeFailed" | "orderNoticeSettled">;
  client: WhatsappQrClient;
  servers: WhatsappQrServer[];
  /** One provider at a time: Meta is dropped once the QR works. */
  disconnectMeta: (restaurantId: string) => Promise<unknown>;
  now?: () => Date;
}

export function createWhatsappQrService({
  sessions,
  notices,
  bell,
  client,
  servers,
  disconnectMeta,
  now = () => new Date(),
}: WhatsappQrDependencies) {
  const serverOf = (row: WhatsappSessionRow) => servers.find(({ id }) => id === row.serverId) ?? null;

  function requireAvailable() {
    if (servers.length === 0) throw new WhatsappQrUnavailableError();
  }

  async function serverWithRoom(): Promise<WhatsappQrServer> {
    const counts = await sessions.countByServer(new Date(now().getTime() - LINKING_LIFETIME_MS));
    const used = (server: WhatsappQrServer) => counts.get(server.id) ?? 0;
    const [best] = [...servers].sort((a, b) => b.capacity - used(b) - (a.capacity - used(a)));
    if (!best || used(best) >= best.capacity) {
      console.error("[whatsapp-qr] every server is full");
      throw new WhatsappQrFullError();
    }
    if (used(best) + 1 >= best.capacity * NEARLY_FULL) {
      console.error(`[whatsapp-qr] server ${best.id} at ${used(best) + 1} of ${best.capacity}`);
    }
    return best;
  }

  async function onConnected(row: WhatsappSessionRow, phone: string): Promise<WhatsappQrEventReply> {
    const { restaurantId } = row;
    const inUse = async (): Promise<WhatsappQrEventReply> => {
      // The row stays so the open dialog can ask the server why it stopped.
      await sessions.update(restaurantId, {
        status: row.status === "linking" ? "linking" : "disconnected",
        statusDetail: "Ese número ya está conectado en otro local.",
        updatedAt: now(),
      });
      return { accepted: false, reason: "in_use" };
    };
    if (await sessions.phoneInUseElsewhere(restaurantId, phone)) return inUse();

    const at = now();
    const newNumber = row.phone !== phone;
    try {
      await translatingUniqueViolations(() =>
        sessions.update(
          restaurantId,
          {
            status: "connected",
            phone,
            statusDetail: null,
            connectedAt: newNumber || !row.connectedAt ? at : row.connectedAt,
            updatedAt: at,
          },
          // Customers write to the local's WhatsApp: notices only reach them from that number. A reconnection
          // does not touch what the local may have changed since.
          newNumber ? anyLocalWhatsappFor(phone) : null,
        ),
      );
    } catch (error) {
      if (error instanceof UniqueViolationError) return inUse();
      throw error;
    }
    const meta = await notices.findConnection(restaurantId);
    if (meta && meta.status !== "disconnected") await disconnectMeta(restaurantId);
    await bell.whatsappRestored(restaurantId);
    return { accepted: true };
  }

  async function onMessageStatus(event: Extract<WhatsappQrEvent, { type: "message_status" }>): Promise<void> {
    const { restaurantId, jobId, status, errorCode } = event;
    const notice = await notices.findNotificationByWaMessageId(restaurantId, jobId);
    if (!notice) return;
    const updatedAt = now();
    if (status === "expired" || status === "unknown") {
      // Nobody can tell whether it went out: a person decides with "Avisar". It is never sent again by itself.
      if (notice.status !== "sending") return;
      await notices.updateNotification(restaurantId, notice.id, { channel: "manual", status: "pending_manual", updatedAt });
      return;
    }
    if (NOTICE_STATUS_RANK[status] <= NOTICE_STATUS_RANK[notice.status]) return;
    const failed = status === "failed";
    await notices.updateNotification(restaurantId, notice.id, {
      channel: "text",
      status,
      errorCode: failed ? (errorCode ?? "UNKNOWN") : null,
      errorMessage: failed ? (FAILED_DETAILS[errorCode ?? ""] ?? "WhatsApp no aceptó el mensaje.") : null,
      updatedAt,
    });
    if (failed) await bell.orderNoticeFailed(restaurantId, notice.orderId, notice.targetStatus);
    else {
      await bell.orderNoticeSettled(restaurantId, notice.orderId);
      // It also ends a "se desconectó" opened because the server did not answer.
      await bell.whatsappRestored(restaurantId);
    }
  }

  async function status(restaurantId: string): Promise<WhatsappQrStatus> {
    requireAvailable();
    const row = await sessions.find(restaurantId);
    const server = row && serverOf(row);
    const link = server ? await client.view(server, restaurantId) : IDLE_LINK;
    return { session: toQrSession(row), link };
  }

  return {
    available: servers.length > 0,
    status,

    /** Shows a new QR (or a code, with a phone). It also reconnects a session that stopped. */
    async start(restaurantId: string, input: WhatsappQrStartInput): Promise<WhatsappQrStatus> {
      requireAvailable();
      let row = await sessions.find(restaurantId);
      if (row && !serverOf(row)) {
        // Its server no longer exists: it links again somewhere else.
        await sessions.delete(restaurantId);
        row = null;
      }
      const server = row ? serverOf(row)! : await serverWithRoom();
      if (!row) {
        const meta = await notices.findConnection(restaurantId);
        await sessions.create(restaurantId, server.id, meta?.autoSend ?? true, now());
      } else if (row.status === "linking") {
        await sessions.update(restaurantId, { updatedAt: now() });
      }
      const link = await client.start(server, restaurantId, input.phone);
      return { session: toQrSession(await sessions.find(restaurantId)), link };
    },

    async setAutoSend(restaurantId: string, autoSend: boolean): Promise<void> {
      requireAvailable();
      if (!(await sessions.find(restaurantId))) throw new WhatsappError("WhatsApp no está conectado");
      await sessions.update(restaurantId, { autoSend, updatedAt: now() });
    },

    /** On purpose: the device is removed from the phone and nobody is told. */
    async disconnect(restaurantId: string): Promise<void> {
      const row = await sessions.find(restaurantId);
      if (!row) return;
      // Deleted first: if the server does not answer now, its next event gets "gone" and it unlinks by itself.
      await sessions.delete(restaurantId);
      await bell.whatsappRestored(restaurantId);
      const server = serverOf(row);
      try {
        if (server) await client.stop(server, restaurantId);
      } catch (error) {
        if (!(error instanceof WhatsappQrServerError)) throw error;
      }
    },

    /** Hands a message to the server. `false` when it cannot go out by itself. */
    async send(row: WhatsappSessionRow, message: WhatsappQrMessageRequest): Promise<boolean> {
      const server = serverOf(row);
      if (!server) return false;
      try {
        return await client.send(server, row.restaurantId, message);
      } catch (error) {
        if (!(error instanceof WhatsappQrServerError)) throw error;
        // The server is down and cannot say so itself.
        await bell.whatsappDisconnected(row.restaurantId);
        return false;
      }
    },

    /** Every event can arrive more than once. */
    async handleEvent(event: WhatsappQrEvent): Promise<WhatsappQrEventReply> {
      const { restaurantId } = event;
      const row = await sessions.find(restaurantId);
      if (!row || row.serverId !== event.serverId) return { accepted: false, reason: "gone" };

      switch (event.type) {
        case "connected":
          return onConnected(row, event.phone);
        case "disconnected":
        case "restricted":
          await sessions.update(restaurantId, {
            status: event.type,
            statusDetail: event.type === "restricted" ? RESTRICTED_DETAIL : DISCONNECT_DETAILS[event.reason],
            updatedAt: now(),
          });
          if (row.status !== "linking") await bell.whatsappDisconnected(restaurantId);
          return { accepted: true };
        case "inbound": {
          const customer = await notices.findInboundCustomer(restaurantId, event.phone, null);
          // A phone with the clock ahead must not keep the 24-hour window open longer.
          if (customer) await notices.recordInbound(customer, new Date(Math.min(event.at, now().getTime())), null);
          return { accepted: true, recorded: customer !== null };
        }
        case "message_status":
          await onMessageStatus(event);
          return { accepted: true };
      }
    },
  };
}

export type WhatsappQrService = ReturnType<typeof createWhatsappQrService>;

export type WhatsappQrEnv = Parameters<typeof whatsappIntegrationsFor>[0];

export function whatsappQrServiceFor(env: WhatsappQrEnv): WhatsappQrService {
  return createWhatsappQrService({
    sessions: createWhatsappSessionsRepository(env.DB),
    notices: createWhatsappRepository(env.DB),
    bell: notificationsServiceFor(env.DB),
    client: env.WHATSAPP_QR_CLIENT ?? createWhatsappQrClient(env.WHATSAPP_QR_SECRET ?? ""),
    servers: whatsappQrServers(env),
    disconnectMeta: (restaurantId) => whatsappIntegrationsFor(env).disconnect(restaurantId),
  });
}
