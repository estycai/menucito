import makeWASocket, {
  DisconnectReason,
  defaultReconnectPolicy,
  generateMessageIDV2,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isLidUser,
  isPnUser,
  jidDecode,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  proto,
  toNumber,
  useSqliteAuthState,
  type WAMessage,
} from "baileys";
import P from "pino";

/** The only file that knows Baileys: one linked number, reported through plain callbacks. */

export type AckStatus = "sent" | "delivered" | "read" | "failed";

export interface ConnectionHandlers {
  onQr(qr: string): void;
  onPaired(): void;
  onPasskeyRequired(): void;
  onOpen(phone: string): void;
  onClose(info: { statusCode: number | undefined; willRetry: boolean; paired: boolean }): void;
  /** Someone wrote to the number. The content never leaves this file. */
  onInbound(phone: string, at: number): void;
  onAck(waId: string, status: AckStatus, errorCode: string | null): void;
  /** WhatsApp blocks sending until `until` (`null` when it did not say), or lifted the block. */
  onTimeLock(active: boolean, until: number | null): void;
}

export interface Connection {
  readonly paired: boolean;
  start(): void;
  requestCode(phone: string): Promise<string>;
  newMessageId(): string;
  /** `false` when the phone has no WhatsApp. */
  sendText(phone: string, body: string, waId: string): Promise<boolean>;
  /** Removes the device from the phone, then closes. */
  logout(): Promise<void>;
  close(): Promise<void>;
}

export interface ConnectOptions {
  dbPath: string;
  handlers: ConnectionHandlers;
  /** Text of a message sent before, for phones that ask for it again. */
  sentBody(waId: string): string | null;
}

export type Connect = (options: ConnectOptions) => Promise<Connection>;

/** WhatsApp restricted or banned the account: trying again makes it worse. */
export const RESTRICTED_CODES: ReadonlySet<number> = new Set([402, 403, 406]);
const EARLY_RETRIES = 3;
const LOGOUT_TIMEOUT_MS = 10_000;

/** Delay before reconnecting, or `false` to stop. A new link retries only while no QR was shown. */
export function reconnectDelay(context: {
  statusCode: number | undefined;
  initiatedBy: "local" | "server" | "transport";
  attempt: number;
  paired: boolean;
  qrShown: boolean;
}): number | false {
  const { statusCode, initiatedBy, attempt, paired, qrShown } = context;
  if (statusCode !== undefined && RESTRICTED_CODES.has(statusCode)) return false;
  if (!paired && statusCode !== DisconnectReason.restartRequired) {
    return !qrShown && initiatedBy !== "local" && attempt <= EARLY_RETRIES ? 1_500 : false;
  }
  return defaultReconnectPolicy({ error: undefined, statusCode, initiatedBy, attempt, isLoggedIn: paired });
}

const { RECENT, FULL } = proto.HistorySync.HistorySyncType;
const { ERROR, SERVER_ACK, DELIVERY_ACK, READ, PLAYED } = proto.WebMessageInfo.Status;
const ACKS: Partial<Record<proto.WebMessageInfo.Status, AckStatus>> = {
  [ERROR]: "failed",
  [SERVER_ACK]: "sent",
  [DELIVERY_ACK]: "delivered",
  [READ]: "read",
  [PLAYED]: "read",
};

export const connectBaileys: Connect = async ({ dbPath, handlers, sentBody }) => {
  // Silent on purpose: Baileys logs can carry phones and message data.
  const logger = P({ level: "silent" });
  const { state, saveCreds, close: closeAuth } = await useSqliteAuthState({ dbPath, driver: "node:sqlite" });
  const paired = () => Boolean(state.creds.account);
  let qrShown = false;
  let closes = 0;
  let closed = false;

  const sock = makeWASocket({
    logger,
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
    autoConnect: false,
    // The platform goes first: "Linked devices" shows it next to the browser name.
    browser: ["Sale Comanda", "Chrome", "10.0"],
    qrTimeout: 60_000,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    // The small first chunks stay: they carry the LID-to-phone pairs. Nothing of them is stored.
    shouldSyncHistoryMessage: ({ syncType }) => syncType !== RECENT && syncType !== FULL,
    shouldIgnoreJid: (jid) => Boolean(isJidGroup(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)),
    getMessage: async (key) => {
      const body = key.fromMe && key.id ? sentBody(key.id) : null;
      return body === null ? undefined : { conversation: body };
    },
    reconnect: ({ statusCode, initiatedBy, attempt }) =>
      reconnectDelay({ statusCode, initiatedBy, attempt, paired: paired(), qrShown }),
  });

  /** The phone of a private chat, or `null` when WhatsApp only gives its hidden id (LID). */
  async function phoneOf(message: WAMessage): Promise<string | null> {
    const { remoteJid, remoteJidAlt } = message.key;
    let jid = [remoteJid, remoteJidAlt].find((candidate) => candidate && isPnUser(candidate));
    if (!jid && remoteJid && isLidUser(remoteJid)) {
      jid = (await sock.signalRepository.lidMapping.getPNForLID(remoteJid)) ?? undefined;
    }
    return jid ? (jidDecode(jid)?.user ?? null) : null;
  }

  sock.ev.on("creds.update", () => {
    saveCreds().catch(() => console.error("[whatsapp] could not save the credentials"));
  });

  sock.ev.on("connection.update", (update) => {
    const { connection, lastDisconnect, qr, isNewLogin, reachoutTimeLock } = update;
    if (qr) {
      qrShown = true;
      handlers.onQr(qr);
    }
    if (isNewLogin) handlers.onPaired();
    // Reported since 7.4.0; harmless before.
    if ((update as { passkeyRequired?: boolean }).passkeyRequired) handlers.onPasskeyRequired();
    if (reachoutTimeLock) {
      handlers.onTimeLock(reachoutTimeLock.isActive === true, reachoutTimeLock.timeEnforcementEnds?.getTime() ?? null);
    }
    if (connection === "open") {
      closes = 0;
      handlers.onOpen(jidDecode(sock.user?.id)?.user ?? "");
    } else if (connection === "close" && !closed) {
      closes += 1;
      const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
      const initiatedBy = lastDisconnect?.initiatedBy ?? "transport";
      const context = { statusCode, initiatedBy, attempt: closes, paired: paired(), qrShown };
      handlers.onClose({ statusCode, willRetry: reconnectDelay(context) !== false, paired: paired() });
    }
  });

  sock.ev.on("messages.upsert", ({ messages }) => {
    for (const message of messages) {
      if (message.key.fromMe || !message.message || message.message.protocolMessage) continue;
      const at = toNumber(message.messageTimestamp) * 1000;
      if (!at) continue;
      phoneOf(message).then(
        (phone) => phone && handlers.onInbound(phone, at),
        () => {},
      );
    }
  });

  sock.ev.on("messages.update", (updates) => {
    for (const { key, update } of updates) {
      const status = update.status == null ? undefined : ACKS[update.status];
      if (!key.fromMe || !key.id || !status) continue;
      handlers.onAck(key.id, status, status === "failed" ? (update.messageStubParameters?.[0] ?? null) : null);
    }
  });

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    await sock.destroy();
    await saveCreds().catch(() => {});
    closeAuth();
  }

  return {
    get paired() {
      return paired();
    },
    start: () => {
      // Every failure also arrives as `connection: "close"`.
      sock.connect().catch(() => {});
    },
    requestCode: (phone) => sock.requestPairingCode(phone),
    newMessageId: () => generateMessageIDV2(sock.user?.id),
    async sendText(phone, body, waId) {
      const [found] = (await sock.onWhatsApp(`${phone}@s.whatsapp.net`)) ?? [];
      if (!found?.exists) return false;
      await sock.sendMessage(jidNormalizedUser(found.jid), { text: body, linkPreview: null }, { messageId: waId });
      return true;
    },
    async logout() {
      if (!closed && paired()) {
        await Promise.race([
          sock.logout().catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, LOGOUT_TIMEOUT_MS).unref()),
        ]);
      }
      await close();
    },
    close,
  };
};
