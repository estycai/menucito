#!/usr/bin/env node
// Deploys one environment (21a): remote D1 migrations, admin build, API Worker (serves the admin), web build, web Worker.
// Usage: pnpm deploy:staging | pnpm deploy:production. Needs `wrangler login` (or CLOUDFLARE_API_TOKEN).
// Migrations run before the code, so each one must stay compatible with the previous code.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ENVS = {
  staging: {
    db: "menucito-staging",
    web: "staging.salecomanda.com",
    app: "app-staging.salecomanda.com",
    ops: "ops-staging.salecomanda.com",
  },
  production: {
    db: "menucito-prod",
    web: "salecomanda.com",
    app: "app.salecomanda.com",
    ops: "ops.salecomanda.com",
  },
};

const envName = process.argv[2];
const target = ENVS[envName];
if (!target) {
  console.error(`Usage: node scripts/deploy.mjs <${Object.keys(ENVS).join("|")}>`);
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Reads KEY=value pairs from a local, gitignored .env file (missing file = no values). */
function readEnvFile(path) {
  try {
    return Object.fromEntries(
      readFileSync(path, "utf8")
        .split(/\r?\n/)
        .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
        .filter(Boolean)
        .map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]),
    );
  } catch {
    return {};
  }
}

// The browser Maps keys are public (they ship in the bundle) but stay out of git; reuse the local ones.
const adminLocal = { ...readEnvFile(join(root, "apps/admin/.env")), ...readEnvFile(join(root, "apps/admin/.env.local")) };
const webLocal = { ...readEnvFile(join(root, "apps/web/.env")), ...readEnvFile(join(root, "apps/web/.env.local")) };

function run(cmd, cwd, env = {}) {
  console.log(`\n> ${cmd}  (${cwd})`);
  execSync(cmd, { cwd: join(root, cwd), stdio: "inherit", env: { ...process.env, ...env } });
}

run(`pnpm exec wrangler d1 migrations apply ${target.db} --remote --env ${envName}`, "apps/api", { CI: "true" });

run("pnpm build", "apps/admin", {
  VITE_PUBLIC_BASE: target.web,
  VITE_GOOGLE_MAPS_KEY: adminLocal.VITE_GOOGLE_MAPS_KEY ?? "",
  // Never ship the free plan switch; process env wins over apps/admin/.env.
  VITE_PLAN_SWITCH: "false",
  // Public ids of the Meta app (one app for staging and production); Integraciones stays hidden
  // until the API also has META_APP_ID/META_APP_SECRET/WHATSAPP_TOKEN_KEY for that environment.
  VITE_META_APP_ID: adminLocal.VITE_META_APP_ID ?? "",
  VITE_META_ES_CONFIG_ID: adminLocal.VITE_META_ES_CONFIG_ID ?? "",
  VITE_SALES_WHATSAPP: adminLocal.VITE_SALES_WHATSAPP ?? "",
});
run(`pnpm exec wrangler deploy --env ${envName}`, "apps/api");

run("pnpm build", "apps/ops");
run(`pnpm exec wrangler deploy --env ${envName}`, "apps/ops");

run("pnpm build", "apps/web", {
  CLOUDFLARE_ENV: envName,
  PUBLIC_API_URL: `https://${target.app}`,
  PUBLIC_ADMIN_URL: `https://${target.app}`,
  PUBLIC_GOOGLE_MAPS_KEY: webLocal.PUBLIC_GOOGLE_MAPS_KEY ?? "",
});
run("pnpm exec wrangler deploy", "apps/web");

console.log(`\nDeployed ${envName}: https://${target.web}, https://${target.app} and https://${target.ops}`);
