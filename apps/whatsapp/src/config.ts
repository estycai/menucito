import { resolve } from "node:path";

export interface Config {
  secret: string;
  serverId: string;
  apiUrl: string;
  port: number;
  dataDir: string;
  maxSessions: number;
}

function positiveInteger(name: string, value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw new Error(`${name} must be a positive integer`);
  return number;
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const secret = env.WHATSAPP_QR_SECRET ?? "";
  if (secret.length < 32) throw new Error("WHATSAPP_QR_SECRET must have at least 32 characters");
  return {
    secret,
    serverId: env.SERVER_ID || "local",
    apiUrl: (env.API_URL || "http://localhost:8787").replace(/\/+$/, ""),
    port: positiveInteger("PORT", env.PORT, 8790),
    dataDir: resolve(env.DATA_DIR || "./data"),
    maxSessions: positiveInteger("MAX_SESSIONS", env.MAX_SESSIONS, 10),
  };
}
