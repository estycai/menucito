#!/usr/bin/env node
// Installs or updates WhatsApp by QR (apps/whatsapp) on a server prepared with apps/whatsapp/deploy/setup.sh.
// Usage: pnpm deploy:whatsapp root@<ip>. The first time needs /etc/sale-comanda-whatsapp.env on the server.
// `--bundle-only` just builds the folder that would be sent.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const target = process.argv[2];
if (!target || (target.startsWith("-") && target !== "--bundle-only")) {
  console.error("Usage: pnpm deploy:whatsapp root@<ip>");
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(join(tmpdir(), "whatsapp-deploy-"));
const bundle = join(work, "app");
const windows = process.platform === "win32";

// Real files instead of links: the folder is built here and runs on Linux.
execFileSync(
  "pnpm",
  ["--filter", "@menucito/whatsapp", "deploy", "--prod", "--legacy", "--config.node-linker=hoisted", `"${bundle}"`],
  { cwd: root, stdio: "inherit", shell: true },
);
// Only what runs. Never the linked accounts or the secrets of this computer.
for (const name of [".turbo", "data", "test", "deploy", ".env", ".env.staging", ".env.example", "tsconfig.json"]) {
  rmSync(join(bundle, name), { recursive: true, force: true });
}
// The only native code: `sharp`, which Baileys uses for pictures. Here it is the one of this computer's system,
// and the service only sends text.
for (const name of ["sharp", "@img", ".bin"]) {
  rmSync(join(bundle, "node_modules", name), { recursive: true, force: true });
}
cpSync(join(root, "apps/whatsapp/deploy/sale-comanda-whatsapp.service"), join(bundle, "sale-comanda-whatsapp.service"));
if (target === "--bundle-only") {
  console.log(bundle);
  process.exit(0);
}

const tar = windows ? join(process.env.SystemRoot, "System32/tar.exe") : "tar";
execFileSync(tar, ["-czf", "app.tgz", "-C", "app", "."], { cwd: work, stdio: "inherit" });
execFileSync("scp", ["app.tgz", `${target}:/root/sale-comanda-whatsapp.tgz`], { cwd: work, stdio: "inherit" });
const install = [
  "set -e",
  "test -f /etc/sale-comanda-whatsapp.env || { echo 'Missing /etc/sale-comanda-whatsapp.env' >&2; exit 1; }",
  "APP=/opt/sale-comanda-whatsapp",
  "rm -rf $APP.new && mkdir -p $APP.new",
  "tar -xzf /root/sale-comanda-whatsapp.tgz -C $APP.new --no-same-owner && rm /root/sale-comanda-whatsapp.tgz",
  "chmod -R a+rX,go-w $APP.new",
  "mv $APP.new/sale-comanda-whatsapp.service /etc/systemd/system/",
  "systemctl daemon-reload",
  "systemctl stop sale-comanda-whatsapp 2>/dev/null || true",
  "rm -rf $APP.old && { test ! -d $APP || mv $APP $APP.old; }",
  "mv $APP.new $APP",
  "systemctl enable --now sale-comanda-whatsapp",
  "sleep 3",
  "curl -fsS http://127.0.0.1:8790/health",
].join("\n");
execFileSync("ssh", [target, "bash -s"], { input: install, stdio: ["pipe", "inherit", "inherit"] });
rmSync(work, { recursive: true, force: true });
console.log("\nWhatsApp by QR is running on the server.");
