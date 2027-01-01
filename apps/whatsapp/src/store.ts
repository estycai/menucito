import { DatabaseSync } from "node:sqlite";
import type { WhatsappQrEvent, WhatsappQrMessageRequest } from "@menucito/shared";

/**
 * The queue of messages and the events the API has not confirmed yet, on disk so a restart loses neither.
 * Message texts are deleted after a day; until then Baileys needs them when a phone asks for a resend.
 */

/** `unconfirmed`: handed to WhatsApp, which never acknowledged it. */
export type JobStatus = "queued" | "sending" | "submitted" | "unconfirmed" | "done";

export interface Job extends WhatsappQrMessageRequest {
  restaurantId: string;
  status: JobStatus;
  waId: string | null;
  createdAt: number;
}

export interface StoredEvent {
  seq: number;
  event: WhatsappQrEvent;
}

const JOB_COLUMNS =
  "job_id AS jobId, restaurant_id AS restaurantId, phone, body, status, wa_id AS waId, created_at AS createdAt";

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS jobs (
      job_id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      phone TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL,
      wa_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status, restaurant_id, created_at);
    CREATE INDEX IF NOT EXISTS jobs_wa ON jobs (wa_id);
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      restaurant_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_restaurant ON events (restaurant_id, seq);
  `);
  const jobs = (where: string, ...values: (string | number)[]) =>
    db.prepare(`SELECT ${JOB_COLUMNS} FROM jobs WHERE ${where}`).all(...values) as unknown as Job[];

  return {
    /** Ignores a `jobId` it already has, whatever happened to it. */
    addJob(restaurantId: string, { jobId, phone, body }: WhatsappQrMessageRequest, at: number): void {
      db.prepare(
        `INSERT INTO jobs (job_id, restaurant_id, phone, body, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'queued', ?, ?) ON CONFLICT DO NOTHING`,
      ).run(jobId, restaurantId, phone, body, at, at);
    },
    nextQueued: (restaurantId: string): Job | null =>
      jobs("status = 'queued' AND restaurant_id = ? ORDER BY created_at, rowid LIMIT 1", restaurantId)[0] ?? null,
    queuedBefore: (at: number) => jobs("status = 'queued' AND created_at <= ?", at),
    queuedOf: (restaurantId: string) => jobs("status = 'queued' AND restaurant_id = ?", restaurantId),
    submittedBefore: (at: number) => jobs("status = 'submitted' AND updated_at <= ?", at),
    /** Jobs a previous process was sending: nobody knows whether they went out. */
    interrupted: () => jobs("status = 'sending'"),
    findByWaId: (waId: string): Job | null => jobs("wa_id = ?", waId)[0] ?? null,
    setJob(jobId: string, status: JobStatus, at: number, waId?: string): void {
      db.prepare("UPDATE jobs SET status = ?, wa_id = COALESCE(?, wa_id), updated_at = ? WHERE job_id = ?").run(
        status,
        waId ?? null,
        at,
        jobId,
      );
    },
    deleteJobsBefore(at: number): void {
      db.prepare("DELETE FROM jobs WHERE created_at < ?").run(at);
    },

    addEvent(event: WhatsappQrEvent): void {
      db.prepare("INSERT INTO events (restaurant_id, payload, created_at) VALUES (?, ?, ?)").run(
        event.restaurantId,
        JSON.stringify(event),
        event.at,
      );
    },
    nextEvent(restaurantId: string): StoredEvent | null {
      const row = db
        .prepare("SELECT seq, payload FROM events WHERE restaurant_id = ? ORDER BY seq LIMIT 1")
        .get(restaurantId) as { seq: number; payload: string } | undefined;
      return row ? { seq: row.seq, event: JSON.parse(row.payload) as WhatsappQrEvent } : null;
    },
    restaurantsWithEvents: (): string[] =>
      (db.prepare("SELECT DISTINCT restaurant_id AS id FROM events").all() as { id: string }[]).map(({ id }) => id),
    deleteEvent(seq: number): void {
      db.prepare("DELETE FROM events WHERE seq = ?").run(seq);
    },
    forget(restaurantId: string): void {
      db.prepare("DELETE FROM jobs WHERE restaurant_id = ?").run(restaurantId);
      db.prepare("DELETE FROM events WHERE restaurant_id = ?").run(restaurantId);
    },
    close: () => db.close(),
  };
}

export type Store = ReturnType<typeof openStore>;
