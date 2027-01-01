import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { readConfig } from "./config.ts";
import { connectBaileys } from "./connection.ts";
import { createEventSender, httpPostEvent } from "./events.ts";
import { createHttpServer } from "./server.ts";
import { createSessions } from "./sessions.ts";
import { openStore } from "./store.ts";

const TICK_MS = 1_000;
const CLEANUP_MS = 60 * 60 * 1000;

const config = readConfig(process.env);
const log = (message: string) => console.log(`[whatsapp] ${new Date().toISOString()} ${message}`);

mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
const store = openStore(join(config.dataDir, "queue.db"));
const events = createEventSender({
  store,
  post: httpPostEvent(config.apiUrl, config.secret),
  onReply: (event, reply) => sessions.onReply(event, reply),
  log,
  now: Date.now,
});
const sessions = createSessions({
  dataDir: config.dataDir,
  serverId: config.serverId,
  maxSessions: config.maxSessions,
  store,
  connect: connectBaileys,
  emit: events.emit,
  log,
});

const server = createHttpServer(sessions, config.secret);
server.on("error", (error) => {
  // Without the port another copy may be running: two with the same sessions disconnect each other.
  console.error("[whatsapp] could not listen", error.message);
  process.exit(1);
});
// Only this machine: a Cloudflare Tunnel publishes it when the API runs elsewhere.
server.listen(config.port, "127.0.0.1", () => {
  log(`listening on http://127.0.0.1:${config.port} as "${config.serverId}"`);
  void sessions.restore();
});

const reportError = (error: unknown) => log(`tick failed: ${error instanceof Error ? error.message : String(error)}`);
setInterval(() => {
  sessions.tick().catch(reportError);
  events.flush().catch(reportError);
}, TICK_MS);
setInterval(() => sessions.deleteOldJobs(), CLEANUP_MS);

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  log("stopping");
  server.close();
  await sessions.shutdown();
  store.close();
  process.exit(0);
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
