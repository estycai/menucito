import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import QRCode from "qrcode";
import type {
  WhatsappQrDisconnectReason,
  WhatsappQrEvent,
  WhatsappQrEventReply,
  WhatsappQrLink,
  WhatsappQrLinkError,
  WhatsappQrLinkState,
  WhatsappQrMessageRequest,
  WhatsappQrMessageStatus,
} from "@menucito/shared";
import { RESTRICTED_CODES, type Connect, type Connection, type ConnectionHandlers } from "./connection.ts";
import type { Store } from "./store.ts";

/** One linked number per local: linking, reconnecting, sending in order and reporting to the API. */

const QR_LIFETIME_MS = 60_000;
/** Nobody is looking at the QR any more: stop asking WhatsApp for new ones. */
const UNWATCHED_LINK_MS = 90_000;
const DISCONNECT_REPORT_MS = 2 * 60_000;
const JOB_LIFETIME_MS = 10 * 60_000;
const ACK_TIMEOUT_MS = 60_000;
const JOB_RETENTION_MS = 24 * 60 * 60_000;
/** 3 s between messages keeps a local under 20 a minute; the random part avoids a fixed rhythm. */
const SEND_GAP_MS = 3_000;
const SEND_GAP_RANDOM_MS = 2_000;
const START_GAP_MS = 500;
/** When WhatsApp does not say how long a block lasts. */
const TIME_LOCK_FALLBACK_MS = 24 * 60 * 60_000;
/** Several messages of one phone in a row become a single event. */
const INBOUND_DELAY_MS = 5_000;
/** A customer already recorded does not need another event for a while. */
const INBOUND_KNOWN_MS = 10 * 60_000;

const SESSION_ID = /^[A-Za-z0-9-]{1,64}$/;
export const isSessionId = (id: string): boolean => SESSION_ID.test(id);

export class SessionError extends Error {
  readonly code: "FULL" | "NOT_CONNECTED";
  constructor(code: "FULL" | "NOT_CONNECTED") {
    super(code);
    this.code = code;
  }
}

interface Session {
  connection: Connection;
  state: WhatsappQrLinkState;
  qr: string | null;
  code: string | null;
  expiresAt: number | null;
  error: WhatsappQrLinkError | null;
  watchedAt: number;
  downSince: number | null;
  /** What the API knows: `null` until the first event of this process. */
  reported: "connected" | "down" | null;
  restricted: { until: number | null } | null;
  phone: string;
  sending: boolean;
  nextSendAt: number;
}

export interface SessionsOptions {
  dataDir: string;
  serverId: string;
  maxSessions: number;
  store: Store;
  connect: Connect;
  emit: (event: WhatsappQrEvent) => void;
  log: (message: string) => void;
  now?: () => number;
  random?: () => number;
}

type EventBody = WhatsappQrEvent extends infer E
  ? E extends WhatsappQrEvent
    ? Omit<E, "serverId" | "restaurantId" | "at">
    : never
  : never;

export function createSessions({
  dataDir,
  serverId,
  maxSessions,
  store,
  connect,
  emit,
  log,
  now = Date.now,
  random = Math.random,
}: SessionsOptions) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const sessions = new Map<string, Session>();
  /** Why a session that is no longer here ended, for the dialog still open in the admin. */
  const lastErrors = new Map<string, WhatsappQrLinkError>();
  const locks = new Map<string, Promise<unknown>>();
  const inbound = new Map<string, { restaurantId: string; phone: string; at: number; dueAt: number }>();
  const knownInbound = new Map<string, number>();

  const fileOf = (id: string) => join(dataDir, `${id}.db`);
  const report = (restaurantId: string, body: EventBody, at = now()) =>
    emit({ ...body, serverId, restaurantId, at } as WhatsappQrEvent);
  const reportJob = (
    job: { restaurantId: string; jobId: string },
    status: WhatsappQrMessageStatus,
    errorCode: string | null = null,
  ) => report(job.restaurantId, { type: "message_status", jobId: job.jobId, status, errorCode });

  function removeFiles(id: string): void {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(`${fileOf(id)}${suffix}`, { force: true });
  }

  /** Runs the changes of one local one after another. */
  function locked<T>(id: string, task: () => Promise<T>): Promise<T> {
    const run = (locks.get(id) ?? Promise.resolve()).then(task, task);
    const settled = run.catch(() => {});
    locks.set(id, settled);
    void settled.then(() => locks.get(id) === settled && locks.delete(id));
    return run;
  }

  /** Closes the session. `unlink` also removes the device from the phone and deletes the files. */
  async function drop(id: string, { unlink, error }: { unlink: boolean; error?: WhatsappQrLinkError }): Promise<void> {
    const session = sessions.get(id);
    sessions.delete(id);
    if (error) lastErrors.set(id, error);
    else lastErrors.delete(id);
    if (session) {
      const keep = session.connection.paired && !unlink;
      await (unlink ? session.connection.logout() : session.connection.close());
      if (keep) return;
    }
    if (unlink || session) removeFiles(id);
  }

  /** What was waiting cannot go out any more: each order offers "Avisar". */
  function giveUpQueue(id: string): void {
    for (const job of store.queuedOf(id)) {
      store.setJob(job.jobId, "done", now());
      reportJob(job, "expired");
    }
  }

  function markDown(id: string, session: Session, body: EventBody): void {
    session.reported = "down";
    giveUpQueue(id);
    report(id, body);
  }

  function markConnected(id: string, session: Session): void {
    session.state = "connected";
    session.downSince = null;
    if (session.restricted || session.reported === "connected") return;
    session.reported = "connected";
    report(id, { type: "connected", phone: session.phone });
  }

  function onClosed(
    id: string,
    session: Session,
    { statusCode, willRetry, paired }: Parameters<ConnectionHandlers["onClose"]>[0],
  ): void {
    session.qr = null;
    session.code = null;
    session.expiresAt = null;
    log(`${id} closed (${statusCode ?? "no code"}), ${willRetry ? "retrying" : "stopped"}`);
    if (willRetry) {
      if (session.state === "connected") session.state = "reconnecting";
      if (paired) session.downSince ??= now();
      return;
    }
    if (!paired) {
      const error = session.error ?? (session.state === "starting" ? "failed" : "expired");
      session.state = "stopped";
      session.error = error;
      void locked(id, async () => {
        if (sessions.get(id) === session) await drop(id, { unlink: false, error });
      });
      return;
    }
    session.state = "stopped";
    if (statusCode !== undefined && RESTRICTED_CODES.has(statusCode)) {
      session.error = "restricted";
      session.restricted = { until: null };
      markDown(id, session, { type: "restricted" });
      return;
    }
    const reason: WhatsappQrDisconnectReason =
      statusCode === 401 ? "logged_out" : statusCode === 440 ? "replaced" : "refused";
    session.error = reason === "replaced" ? "replaced" : "logged_out";
    markDown(id, session, { type: "disconnected", reason });
    if (reason === "replaced") return;
    // The device no longer exists on the phone: the next link starts from zero.
    void locked(id, async () => {
      if (sessions.get(id) !== session) return;
      await drop(id, { unlink: true, error: "logged_out" });
    });
  }

  async function open(id: string, phone?: string): Promise<Session> {
    let session: Session | null = null;
    let codeAsked = false;
    /** Baileys can still report something while the session is being replaced. */
    const ifCurrent = (run: (current: Session) => void) => {
      if (session && sessions.get(id) === session) run(session);
    };

    const connection = await connect({
      dbPath: fileOf(id),
      sentBody: (waId) => store.findByWaId(waId)?.body ?? null,
      handlers: {
        onQr: (qr) =>
          ifCurrent((current) => {
            if (phone) {
              if (codeAsked) return;
              codeAsked = true;
              connection.requestCode(phone).then(
                (code) =>
                  ifCurrent(() => {
                    current.code = code;
                    current.state = "code";
                    current.expiresAt = null;
                  }),
                () =>
                  ifCurrent(() => {
                    current.error = "code_refused";
                    void locked(id, () => drop(id, { unlink: false, error: "code_refused" }));
                  }),
              );
              return;
            }
            const expiresAt = now() + QR_LIFETIME_MS;
            void QRCode.toDataURL(qr, { margin: 2, width: 320 }).then((image) =>
              ifCurrent(() => {
                if (current.state !== "starting" && current.state !== "qr") return;
                current.qr = image;
                current.state = "qr";
                current.expiresAt = expiresAt;
              }),
            );
          }),
        onPaired: () =>
          ifCurrent((current) => {
            current.state = "pairing";
            current.qr = null;
            current.code = null;
            current.expiresAt = null;
          }),
        onPasskeyRequired: () =>
          ifCurrent((current) => {
            current.error = "passkey";
          }),
        onOpen: (openedPhone) =>
          ifCurrent((current) => {
            current.phone = openedPhone || current.phone;
            current.error = null;
            log(`${id} connected`);
            markConnected(id, current);
          }),
        onClose: (info) => ifCurrent((current) => onClosed(id, current, info)),
        onInbound: (from, at) =>
          ifCurrent(() => {
            const key = `${id}:${from}`;
            if ((knownInbound.get(key) ?? 0) > now()) return;
            const waiting = inbound.get(key);
            if (waiting) waiting.at = Math.max(waiting.at, at);
            else inbound.set(key, { restaurantId: id, phone: from, at, dueAt: now() + INBOUND_DELAY_MS });
          }),
        onAck: (waId, status, errorCode) => {
          const job = store.findByWaId(waId);
          if (!job || job.restaurantId !== id) return;
          store.setJob(job.jobId, "done", now());
          reportJob(job, status, errorCode);
        },
        onTimeLock: (active, until) =>
          ifCurrent((current) => {
            if (active) {
              const first = !current.restricted;
              current.restricted = { until: until ?? now() + TIME_LOCK_FALLBACK_MS };
              if (first) markDown(id, current, { type: "restricted" });
            } else if (current.restricted) {
              current.restricted = null;
              if (current.state === "connected") markConnected(id, current);
            }
          }),
      },
    });

    session = {
      connection,
      state: connection.paired ? "reconnecting" : "starting",
      qr: null,
      code: null,
      expiresAt: null,
      error: null,
      watchedAt: now(),
      downSince: connection.paired ? now() : null,
      reported: null,
      restricted: null,
      phone: "",
      sending: false,
      nextSendAt: 0,
    };
    sessions.set(id, session);
    lastErrors.delete(id);
    connection.start();
    return session;
  }

  function view(id: string): WhatsappQrLink {
    const session = sessions.get(id);
    if (!session) {
      const error = lastErrors.get(id) ?? null;
      return { state: error ? "stopped" : "idle", qr: null, code: null, expiresAt: null, error };
    }
    session.watchedAt = now();
    const { state, qr, code, expiresAt, error } = session;
    return { state, qr, code, expiresAt, error };
  }

  async function sendNext(id: string, session: Session): Promise<void> {
    const job = store.nextQueued(id);
    if (!job) return;
    session.sending = true;
    const waId = session.connection.newMessageId();
    // Saved before sending: after a crash this one is reported as unknown, never sent twice.
    store.setJob(job.jobId, "sending", now(), waId);
    try {
      const exists = await session.connection.sendText(job.phone, job.body, waId);
      if (!exists) {
        store.setJob(job.jobId, "done", now());
        reportJob(job, "failed", "NOT_ON_WHATSAPP");
      } else if (store.findByWaId(waId)?.status === "sending") {
        // The acknowledgement can win the race, and then the job is already done.
        store.setJob(job.jobId, "submitted", now());
      }
    } catch {
      store.setJob(job.jobId, "unconfirmed", now());
      reportJob(job, "unknown");
    } finally {
      session.sending = false;
      session.nextSendAt = now() + SEND_GAP_MS + Math.floor(random() * SEND_GAP_RANDOM_MS);
    }
  }

  return {
    view,

    /** Links a number, or reconnects one that stopped. With a phone it asks for a code instead of a QR. */
    start: (id: string, phone?: string): Promise<WhatsappQrLink> =>
      locked(id, async () => {
        const current = sessions.get(id);
        if (current && (current.state === "connected" || current.state === "reconnecting" || current.state === "pairing")) {
          return view(id);
        }
        if (current) await drop(id, { unlink: false });
        else if (sessions.size >= maxSessions) throw new SessionError("FULL");
        await open(id, phone);
        return view(id);
      }),

    stop: (id: string): Promise<void> =>
      locked(id, async () => {
        // A linked session that is not in memory still has to be removed from the phone.
        if (!sessions.has(id) && existsSync(fileOf(id))) await open(id);
        await drop(id, { unlink: true });
        store.forget(id);
      }),

    enqueue(id: string, message: WhatsappQrMessageRequest): void {
      const session = sessions.get(id);
      const usable = session && !session.restricted && (session.state === "connected" || session.state === "reconnecting");
      if (!usable) throw new SessionError("NOT_CONNECTED");
      store.addJob(id, message, now());
    },

    onReply(event: WhatsappQrEvent, reply: WhatsappQrEventReply): void {
      const { restaurantId } = event;
      if (event.type === "inbound" && reply.recorded) {
        knownInbound.set(`${restaurantId}:${event.phone}`, now() + INBOUND_KNOWN_MS);
      }
      if (reply.accepted || !sessions.has(restaurantId)) return;
      const error = reply.reason ?? "gone";
      log(`${restaurantId} refused by the API (${error}), unlinking`);
      void locked(restaurantId, async () => {
        await drop(restaurantId, { unlink: true, error });
        store.forget(restaurantId);
      });
    },

    /** Called every second. */
    async tick(): Promise<void> {
      const at = now();
      for (const job of store.queuedBefore(at - JOB_LIFETIME_MS)) {
        store.setJob(job.jobId, "done", at);
        reportJob(job, "expired");
      }
      for (const job of store.submittedBefore(at - ACK_TIMEOUT_MS)) {
        store.setJob(job.jobId, "unconfirmed", at);
        reportJob(job, "unknown");
      }
      for (const [key, message] of inbound) {
        if (message.dueAt > at) continue;
        inbound.delete(key);
        if (sessions.has(message.restaurantId)) {
          report(message.restaurantId, { type: "inbound", phone: message.phone }, message.at);
        }
      }
      for (const [key, until] of knownInbound) if (until <= at) knownInbound.delete(key);

      const sends: Promise<void>[] = [];
      for (const [id, session] of sessions) {
        const { restricted, state } = session;
        if (restricted?.until && restricted.until <= at && state === "connected") {
          session.restricted = null;
          markConnected(id, session);
        }
        if (session.downSince !== null && at - session.downSince >= DISCONNECT_REPORT_MS && session.reported !== "down") {
          markDown(id, session, { type: "disconnected", reason: "network" });
        }
        const linking = state === "starting" || state === "qr" || state === "code";
        if (linking && at - session.watchedAt >= UNWATCHED_LINK_MS) {
          void locked(id, async () => {
            if (sessions.get(id) === session && !session.connection.paired) {
              await drop(id, { unlink: false, error: "expired" });
            }
          });
        }
        if (state === "connected" && !session.restricted && !session.sending && session.nextSendAt <= at) {
          sends.push(sendNext(id, session));
        }
      }
      await Promise.all(sends);
    },

    /** Opens the saved sessions after a restart, a few at a time. */
    async restore(): Promise<void> {
      for (const job of store.interrupted()) {
        store.setJob(job.jobId, "unconfirmed", now());
        reportJob(job, "unknown");
      }
      const ids = readdirSync(dataDir)
        .filter((name) => name.endsWith(".db"))
        .map((name) => name.slice(0, -3))
        .filter((id) => id !== "queue" && isSessionId(id));
      for (const id of ids) {
        try {
          await locked(id, async () => {
            // Someone may have started it from the admin in the meantime.
            if (sessions.has(id)) return;
            const session = await open(id);
            if (!session.connection.paired) await drop(id, { unlink: false });
          });
        } catch (error) {
          log(`${id} could not be opened: ${error instanceof Error ? error.message : "unknown error"}`);
        }
        await new Promise((resolve) => setTimeout(resolve, START_GAP_MS));
      }
    },

    deleteOldJobs: () => store.deleteJobsBefore(now() - JOB_RETENTION_MS),
    size: () => sessions.size,

    async shutdown(): Promise<void> {
      await Promise.all([...sessions.keys()].map((id) => locked(id, () => drop(id, { unlink: false }))));
    },
  };
}

export type Sessions = ReturnType<typeof createSessions>;
