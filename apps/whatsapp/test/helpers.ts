import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WhatsappQrEvent } from "@menucito/shared";
import type { Connect, ConnectOptions, Connection } from "../src/connection.ts";
import { createSessions } from "../src/sessions.ts";
import { openStore } from "../src/store.ts";

export interface FakeConnection extends Connection {
  options: ConnectOptions;
  paired: boolean;
  sent: { phone: string; body: string; waId: string }[];
  loggedOut: boolean;
  closed: boolean;
  send: (phone: string) => Promise<boolean>;
  code: () => Promise<string>;
}

export const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Sessions with a Baileys that does what the test says, and a clock the test moves. */
export function setup({ maxSessions = 10, dataDir = mkdtempSync(join(tmpdir(), "wa-qr-")) } = {}) {
  const clock = { now: 1_000_000_000_000 };
  const events: WhatsappQrEvent[] = [];
  const connections: FakeConnection[] = [];
  const pairedFiles = new Set<string>();
  const connect: Connect = async (options) => {
    const paired = existsSync(options.dbPath) && pairedFiles.has(options.dbPath);
    writeFileSync(options.dbPath, "");
    let messageIds = 0;
    const connection: FakeConnection = {
      options,
      paired,
      sent: [],
      loggedOut: false,
      closed: false,
      send: async () => true,
      code: async () => "ABCD1234",
      start: () => {},
      requestCode: () => connection.code(),
      newMessageId: () => `wa-${connections.length}-${++messageIds}`,
      async sendText(phone, body, waId) {
        connection.sent.push({ phone, body, waId });
        return connection.send(phone);
      },
      async logout() {
        connection.loggedOut = true;
        connection.closed = true;
      },
      async close() {
        connection.closed = true;
      },
    };
    connections.push(connection);
    return connection;
  };
  const store = openStore(join(dataDir, "queue.db"));
  const sessions = createSessions({
    dataDir,
    serverId: "local",
    maxSessions,
    store,
    connect,
    emit: (event) => events.push(event),
    log: () => {},
    now: () => clock.now,
    random: () => 0,
  });
  const last = () => connections.at(-1)!;

  return {
    clock,
    dataDir,
    events,
    connections,
    pairedFiles,
    store,
    sessions,
    last,
    async link(id: string, phone = "5491155550000") {
      await sessions.start(id);
      const connection = last();
      connection.paired = true;
      pairedFiles.add(connection.options.dbPath);
      connection.options.handlers.onPaired();
      connection.options.handlers.onOpen(phone);
      return connection;
    },
    async advance(ms: number) {
      clock.now += ms;
      await sessions.tick();
      await flush();
    },
  };
}
