import {
  WHATSAPP_MESSAGES,
  WHATSAPP_WINDOW_MS,
  anyLocalWhatsappFor,
  localWhatsappFor,
  type WhatsappAutoSendInput,
  type WhatsappConnection,
  type WhatsappConnectInput,
  type WhatsappIntegration,
  type WhatsappNoticeConfig,
} from "@menucito/shared";
import type { Env } from "../env";
import type { OrderMessagesRepository } from "../repositories/order-messages";
import { createOrderMessagesRepository } from "../repositories/order-messages";
import type { WhatsappSessionsRepository } from "../repositories/whatsapp-sessions";
import { createWhatsappSessionsRepository } from "../repositories/whatsapp-sessions";
import type { WhatsappRepository } from "../repositories/whatsapp";
import { createWhatsappRepository } from "../repositories/whatsapp";
import { UniqueViolationError, translatingUniqueViolations } from "../repositories/errors";
import type { WhatsappConnectionRow } from "../db/schema";
import { notificationsServiceFor, type NotificationsService } from "./notifications";
import { WhatsappError, WhatsappPhoneInUseError, WhatsappUnavailableError } from "./errors";
import { toQrSession, whatsappQrServiceFor } from "./whatsapp-qr";
import { encryptToken, decryptToken, registrationPin } from "../whatsapp/crypto";
import { registrationErrorMessage } from "../whatsapp/errors";
import { whatsappQrServers } from "../whatsapp/qr-client";
import { createWhatsappClient, type WhatsappClient } from "../whatsapp/graph";

/** A Meta app with WhatsApp, the secret and the token key are all needed to offer the feature. */
export function isWhatsappConfigured(env: Pick<Env, "META_APP_ID" | "META_APP_SECRET" | "WHATSAPP_TOKEN_KEY">): boolean {
  return Boolean(env.META_APP_ID && env.META_APP_SECRET && env.WHATSAPP_TOKEN_KEY);
}

function toConnection(row: WhatsappConnectionRow | null): WhatsappConnection | null {
  if (!row) return null;
  return {
    status: row.status as WhatsappConnection["status"],
    displayPhone: row.displayPhone,
    displayName: row.displayName,
    businessVerified: row.businessVerified,
    coexistence: row.coexistence,
    autoSend: row.autoSend,
    statusDetail: row.statusDetail,
    connectedAt: row.connectedAt.getTime(),
  };
}

export interface IntegrationsDependencies {
  repo: WhatsappRepository;
  qrSessions: WhatsappSessionsRepository;
  /** One provider at a time: the QR is dropped once Meta works. */
  disconnectQr: (restaurantId: string) => Promise<void>;
  qrAvailable: boolean;
  orderMessages: OrderMessagesRepository;
  bell: Pick<NotificationsService, "whatsappRestored">;
  client: WhatsappClient;
  tokenKey: string;
  configured: boolean;
  now?: () => Date;
}

export function createWhatsappIntegrationsService({
  repo,
  qrSessions,
  disconnectQr,
  qrAvailable,
  orderMessages,
  bell,
  client,
  tokenKey,
  configured,
  now = () => new Date(),
}: IntegrationsDependencies) {
  function requireConfigured() {
    if (!configured) throw new WhatsappUnavailableError();
  }

  function requireAnyProvider() {
    if (!configured && !qrAvailable) throw new WhatsappUnavailableError();
  }

  async function get(restaurantId: string): Promise<WhatsappIntegration> {
    requireAnyProvider();
    const [connection, qrSession, stats, localWhatsapp] = await Promise.all([
      repo.findConnection(restaurantId),
      qrSessions.find(restaurantId),
      repo.statsSince(restaurantId, new Date(now().getTime() - 30 * WHATSAPP_WINDOW_MS)),
      repo.findLocalWhatsapp(restaurantId),
    ]);
    return {
      metaAvailable: configured,
      qrAvailable,
      connection: toConnection(connection),
      qrSession: toQrSession(qrSession),
      stats,
      localWhatsapp: localWhatsapp ?? "",
    };
  }

  /** The orders screen needs the switch, the connection and the messages to know what goes out by itself. */
  async function noticeConfig(restaurantId: string): Promise<WhatsappNoticeConfig> {
    const [connection, qrSession, templates] = await Promise.all([
      repo.findConnection(restaurantId),
      qrSessions.find(restaurantId),
      orderMessages.list(restaurantId),
    ]);
    const byQr = qrSession?.status === "connected";
    const byMeta = connection?.status === "connected";
    return {
      available: configured || qrAvailable,
      connected: byQr || byMeta,
      disconnected:
        !byQr &&
        !byMeta &&
        (connection?.status === "error" || qrSession?.status === "disconnected" || qrSession?.status === "restricted"),
      autoSend: (byQr ? qrSession.autoSend : connection?.autoSend) ?? false,
      needsRecentMessage: !byQr,
      templates,
    };
  }

  return {
    get,
    noticeConfig,

    async connect(restaurantId: string, input: WhatsappConnectInput): Promise<WhatsappConnection> {
      requireConfigured();
      const current = await repo.findConnection(restaurantId);
      try {
        const token = await client.exchangeCode(input.code);
        await client.subscribeApp(input.wabaId, token.accessToken);
        const phoneNumberId =
          input.phoneNumberId ?? (await client.firstPhoneNumberId(input.wabaId, token.accessToken));
        if (!phoneNumberId) throw new Error("The WABA has no phone number");
        const [profile, businessVerified] = await Promise.all([
          client.phoneProfile(phoneNumberId, token.accessToken),
          client.businessVerified(input.wabaId, token.accessToken),
        ]);
        const coexistence = input.coexistence === true || profile.onBusinessApp;
        if (!coexistence && !profile.registered) {
          try {
            await client.registerPhone(phoneNumberId, token.accessToken, await registrationPin(tokenKey, phoneNumberId));
          } catch (error) {
            const reason = registrationErrorMessage(error);
            throw reason ? new WhatsappError(reason) : error;
          }
        }
        const localWhatsapp = localWhatsappFor(profile.displayPhone);
        if (await qrSessions.linkedElsewhere(restaurantId, localWhatsapp ?? profile.displayPhone)) {
          throw new WhatsappPhoneInUseError();
        }
        const at = now();
        const accessTokenEnc = await encryptToken(tokenKey, token.accessToken);
        await translatingUniqueViolations(() =>
          repo.upsertConnection(
            restaurantId,
            {
              wabaId: input.wabaId,
              phoneNumberId,
              displayPhone: profile.displayPhone,
              displayName: profile.displayName,
              accessTokenEnc,
              tokenExpiresAt: token.expiresAt,
              status: "connected",
              statusDetail: null,
              businessVerified,
              coexistence,
              // The switch starts on; a local that already turned it off keeps its choice.
              autoSend: current?.autoSend ?? true,
              connectedAt: at,
            },
            at,
            // Customers write to the local's WhatsApp: notices only reach them from that same number.
            localWhatsapp,
          ),
        );
        await disconnectQr(restaurantId);
        await bell.whatsappRestored(restaurantId);
        return toConnection(await repo.findConnection(restaurantId))!;
      } catch (error) {
        if (error instanceof UniqueViolationError && error.columns.includes("phone_number_id")) {
          throw new WhatsappPhoneInUseError();
        }
        if (error instanceof WhatsappError || error instanceof WhatsappPhoneInUseError) throw error;
        console.error("[whatsapp] connect failed", error instanceof Error ? error.message : String(error));
        throw new WhatsappError();
      }
    },

    /** "Usar WhatsApp Business": the connected number becomes the local's WhatsApp. */
    async useAsLocalWhatsapp(restaurantId: string): Promise<WhatsappIntegration> {
      requireAnyProvider();
      const [connection, qrSession] = await Promise.all([
        repo.findConnection(restaurantId),
        qrSessions.find(restaurantId),
      ]);
      const phone =
        qrSession?.status === "connected"
          ? qrSession.phone
          : connection?.status === "connected"
            ? connection.displayPhone
            : null;
      if (!phone) throw new WhatsappError(WHATSAPP_MESSAGES.notConnected);
      const whatsapp = anyLocalWhatsappFor(phone);
      if (!whatsapp) throw new WhatsappError(WHATSAPP_MESSAGES.invalidLocalNumber);
      await repo.setLocalWhatsapp(restaurantId, whatsapp, now());
      return get(restaurantId);
    },

    async setAutoSend(restaurantId: string, input: WhatsappAutoSendInput): Promise<WhatsappIntegration> {
      requireConfigured();
      if (!(await repo.findConnection(restaurantId))) throw new WhatsappError("WhatsApp no está conectado");
      await repo.updateConnection(restaurantId, { autoSend: input.autoSend, updatedAt: now() });
      return get(restaurantId);
    },

    async disconnect(restaurantId: string): Promise<WhatsappIntegration> {
      requireConfigured();
      const connection = await repo.findConnection(restaurantId);
      if (connection?.accessTokenEnc) {
        try {
          await client.unsubscribeApp(connection.wabaId, await decryptToken(tokenKey, connection.accessTokenEnc));
        } catch (error) {
          // The local asked to disconnect: a Meta failure must not keep the token stored.
          console.warn("[whatsapp] unsubscribe failed", error instanceof Error ? error.message : String(error));
        }
      }
      await repo.updateConnection(restaurantId, {
        status: "disconnected",
        statusDetail: null,
        accessTokenEnc: null,
        tokenExpiresAt: null,
        updatedAt: now(),
      });
      // Disconnecting on purpose settles an older "se desconectó" too.
      await bell.whatsappRestored(restaurantId);
      return get(restaurantId);
    },
  };
}

export type WhatsappIntegrationsService = ReturnType<typeof createWhatsappIntegrationsService>;

export function whatsappIntegrationsFor(
  env: Pick<
    Env,
    | "DB"
    | "META_APP_ID"
    | "META_APP_SECRET"
    | "WHATSAPP_TOKEN_KEY"
    | "WHATSAPP_CLIENT"
    | "WHATSAPP_WEBHOOK_URL"
    | "WHATSAPP_WEBHOOK_VERIFY_TOKEN"
    | "WHATSAPP_QR_SERVERS"
    | "WHATSAPP_QR_SECRET"
    | "WHATSAPP_QR_CLIENT"
  >,
): WhatsappIntegrationsService {
  return createWhatsappIntegrationsService({
    repo: createWhatsappRepository(env.DB),
    qrSessions: createWhatsappSessionsRepository(env.DB),
    disconnectQr: (restaurantId) => whatsappQrServiceFor(env).disconnect(restaurantId),
    qrAvailable: whatsappQrServers(env).length > 0,
    orderMessages: createOrderMessagesRepository(env.DB),
    bell: notificationsServiceFor(env.DB),
    client: env.WHATSAPP_CLIENT ?? createWhatsappClient(env),
    tokenKey: env.WHATSAPP_TOKEN_KEY ?? "",
    configured: isWhatsappConfigured(env),
  });
}
