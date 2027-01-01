#!/usr/bin/env node
// Runs WhatsApp by QR (apps/whatsapp) for STAGING on this computer, behind a free Cloudflare quick tunnel ($0).
// Usage: pnpm whatsapp:staging. Needs `cloudflared` and `wrangler login`. It works while this command is open.
// The tunnel address changes on every run, so each run stores the new one in the staging API.
// Only for testing: a real server uses apps/whatsapp/deploy/README.md.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

const children = [];
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  process.exit(code);
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

function start(name, command, args, options) {
  const child = spawn(command, args, options);
  child.on("error", (error) => {
    console.error(`${name}: ${error.message}`);
    stop(1);
  });
  child.on("exit", (code) => {
    if (!stopping) console.error(`${name} stopped (${code})`);
    stop(1);
  });
  children.push(child);
  return child;
}

start("service", process.execPath, [`--env-file=${envFile}`, "src/main.ts"], { cwd: service, stdio: "inherit" });

// `--config` points to an empty file: the quick tunnel must not read a configuration of this computer.
const emptyConfig = join(service, "data/cloudflared-empty.yml");
writeFileSync(emptyConfig, "", { flag: "a" });
const tunnel = start(
  "tunnel",
  "cloudflared",
  ["tunnel", "--config", emptyConfig, "--no-autoupdate", "--url", `http://127.0.0.1:${env.PORT}`],
  { stdio: ["ignore", "ignore", "pipe"] },
);

const url = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("the tunnel gave no address in 60 s")), 60_000);
  let output = "";
  tunnel.stderr.on("data", (chunk) => {
    if (output === null) return;
    output += chunk;
    const match = output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (!match || !output.includes("Registered tunnel connection")) return;
    output = null;
    clearTimeout(timer);
    resolve(match[0]);
  });
}).catch((error) => {
  console.error(error.message);
  stop(1);
});

const secrets = {
  WHATSAPP_QR_SECRET: env.WHATSAPP_QR_SECRET,
  WHATSAPP_QR_SERVERS: JSON.stringify([{ id: env.SERVER_ID, url, capacity: Number(env.MAX_SESSIONS) }]),
};
// Through stdin, so the secret is never in the command line.
execFileSync("pnpm", ["exec", "wrangler", "secret", "bulk", "--env", "staging"], {
  cwd: join(root, "apps/api"),
  input: JSON.stringify(secrets),
  stdio: ["pipe", "ignore", "inherit"],
  shell: process.platform === "win32",
});
console.log(`\nStaging uses this computer: ${url}\nKeep this open. Ctrl+C stops it.\n`);
