#!/usr/bin/env node
// Runs WhatsApp by QR (apps/whatsapp) for STAGING on this computer, behind a free Cloudflare quick tunnel ($0).
// Usage: pnpm whatsapp:staging. Needs `cloudflared` and `wrangler login`. It works while this command is open.
// The tunnel address is temporary: Cloudflare can drop it while cloudflared keeps running (for example after this
// computer sleeps). This command checks it, opens another one when needed and stores it in the staging API.
// Only for testing: a real server uses apps/whatsapp/deploy/README.md.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const PORT = 8791;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const service = join(root, "apps/whatsapp");
const envFile = join(service, ".env.staging");

if (!existsSync(envFile)) {
  const values = {
    WHATSAPP_QR_SECRET: randomBytes(32).toString("hex"),
    SERVER_ID: "staging-1",
    API_URL: "https://app-staging.salecomanda.com",
    PORT,
    // Apart from the local sessions: a number can be linked to both.
    DATA_DIR: "./data/staging",
    MAX_SESSIONS: 10,
  };
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  writeFileSync(envFile, `${lines.join("\n")}\n`, { mode: 0o600 });
}
const env = Object.fromEntries(
  readFileSync(envFile, "utf8").split(/\r?\n/).filter(Boolean).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
);

const CHECK_EVERY_MS = 30_000;
const FAILED_CHECKS = 3;
const MAX_RETRY_MS = 10 * 60_000;
const qrService = spawn(process.execPath, [`--env-file=${envFile}`, "src/main.ts"], { cwd: service, stdio: "inherit" });
let tunnel = null;

function stop(code) {
  tunnel?.kill();
  qrService.kill();
  process.exit(code);
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
qrService.on("error", (error) => {
  console.error(`service: ${error.message}`);
  stop(1);
});
qrService.on("exit", (code) => {
  console.error(`service stopped (${code})`);
  stop(1);
});

// `--config` points to an empty file: the quick tunnel must not read a configuration of this computer.
const emptyConfig = join(service, "data/cloudflared-empty.yml");
mkdirSync(dirname(emptyConfig), { recursive: true });
writeFileSync(emptyConfig, "", { flag: "a" });

function openTunnel() {
  const child = spawn(
    "cloudflared",
    ["tunnel", "--config", emptyConfig, "--no-autoupdate", "--url", `http://127.0.0.1:${env.PORT}`],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  tunnel = child;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the tunnel gave no address in 60 s")), 60_000);
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`cloudflared stopped (${code})`)));
    let output = "";
    child.stderr.on("data", (chunk) => {
      if (output === null) return;
      output += chunk;
      const match = output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (!match || !output.includes("Registered tunnel connection")) return;
      output = null;
      clearTimeout(timer);
      resolve(match[0]);
    });
  });
}

function storeAddress(url) {
  const secrets = {
    WHATSAPP_QR_SECRET: env.WHATSAPP_QR_SECRET,
    WHATSAPP_QR_SERVERS: JSON.stringify([{ id: env.SERVER_ID, url, capacity: Number(env.MAX_SESSIONS) }]),
  };
  return new Promise((resolve, reject) => {
    // Through stdin, so the secret is never in the command line.
    const child = spawn("pnpm", ["exec", "wrangler", "secret", "bulk", "--env", "staging"], {
      cwd: join(root, "apps/api"),
      stdio: ["pipe", "ignore", "inherit"],
      shell: process.platform === "win32",
    });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`wrangler failed (${code})`))));
    child.stdin.end(JSON.stringify(secrets));
  });
}

async function responds(base) {
  try {
    return (await fetch(`${base}/health`, { signal: AbortSignal.timeout(10_000) })).ok;
  } catch {
    return false;
  }
}

/** Returns when the address stopped working. Without internet it waits: another tunnel would not help. */
async function watch(url) {
  for (let failed = 0; failed < FAILED_CHECKS; ) {
    await sleep(CHECK_EVERY_MS);
    if (tunnel.exitCode !== null) return;
    if (await responds(url)) failed = 0;
    else if (await responds(env.API_URL)) failed += 1;
  }
}

// Waits longer after each failure, so a problem never repeats requests to Cloudflare without limit.
let retryMs = CHECK_EVERY_MS;
for (;;) {
  try {
    const url = await openTunnel();
    await storeAddress(url);
    console.log(`\n${new Date().toISOString()} Staging uses this computer: ${url}\nKeep this open. Ctrl+C stops it.\n`);
    const since = Date.now();
    await watch(url);
    console.error(`${new Date().toISOString()} the tunnel stopped responding, opening another one`);
    if (Date.now() - since > MAX_RETRY_MS) retryMs = CHECK_EVERY_MS;
  } catch (error) {
    console.error(`${new Date().toISOString()} ${error.message}`);
  }
  tunnel.kill();
  await sleep(retryMs);
  retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
}
