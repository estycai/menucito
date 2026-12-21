import { createMiddleware } from "hono/factory";
import type { MiddlewareHandler } from "hono";
import type { ApiErrorBody } from "@menucito/shared";
import type { AppEnv, Env } from "../env";
import type { RouteGuard } from "./require-member";

type SuperadminGuardedMiddleware = MiddlewareHandler<AppEnv> & { guard: RouteGuard };

interface JwksCacheEntry {
  keys: JsonWebKey[];
  fetchedAt: number;
}

const JWKS_TTL_MS = 5 * 60 * 1000;
const jwksCache = new Map<string, JwksCacheEntry>();

function isLocalOrigin(url: string | undefined): boolean {
  try {
    const host = new URL(url ?? "").hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
  } catch {
    return false;
  }
}

function notFound(c:Parameters<MiddlewareHandler<AppEnv>>[0]) {
  return c.json<ApiErrorBody>({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
}

function base64UrlToUint8Array(segment: string): Uint8Array<ArrayBuffer> {
  const padded = segment.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (segment.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeJwtPart<T>(segment: string): T | null {
  try {
    const json = new TextDecoder().decode(base64UrlToUint8Array(segment));
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

async function fetchJwks(teamDomain: string, forceRefresh = false): Promise<JsonWebKey[]> {
  const normalized = teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const cached = jwksCache.get(normalized);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < JWKS_TTL_MS) {
    return cached.keys;
  }
  const response = await fetch(`https://${normalized}/cdn-cgi/access/certs`);
  if (!response.ok) return [];
  const data = (await response.json()) as { keys?: JsonWebKey[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache.set(normalized, { keys, fetchedAt: Date.now() });
  return keys;
}

async function verifySignature(
  signingInput: string,
  signatureB64: string,
  alg: string,
  jwk: JsonWebKey,
): Promise<boolean> {
  try {
    const algorithm =
      alg === "RS256"
        ? ({ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const)
        : alg === "ES256"
          ? ({ name: "ECDSA", namedCurve: "P-256" } as const)
          : null;
    if (!algorithm) return false;
    const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]);
    const verifyParams =
      alg === "ES256" ? ({ name: "ECDSA", hash: "SHA-256" } as const) : ({ name: "RSASSA-PKCS1-v1_5" } as const);
    const data = new TextEncoder().encode(signingInput);
    const signature = base64UrlToUint8Array(signatureB64);
    return await crypto.subtle.verify(verifyParams, key, signature, data);
  } catch {
    return false;
  }
}

interface AccessJwtHeader {
  alg?: string;
  kid?: string;
}

interface AccessJwtPayload {
  aud?: string | string[];
  email?: string;
  exp?: number;
  nbf?: number;
}

async function verifyAccessJwt(token: string, env: Env, nowMs: number): Promise<string | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decodeJwtPart<AccessJwtHeader>(headerPart);
  const payload = decodeJwtPart<AccessJwtPayload>(payloadPart);
  if (!header?.alg || !payload) return null;

  const expectedAud = env.ACCESS_AUD?.trim();
  if (!expectedAud) return null;
  const audList = Array.isArray(payload.aud) ? payload.aud : typeof payload.aud === "string" ? [payload.aud] : [];
  if (!audList.includes(expectedAud)) return null;

  const nowSec = Math.floor(nowMs / 1000);
  if (typeof payload.exp !== "number" || nowSec >= payload.exp) return null;
  if (typeof payload.nbf === "number" && nowSec < payload.nbf) return null;

  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  if (!email) return null;

  const allowed = (env.SUPERADMIN_EMAILS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (!allowed.includes(email)) return null;

  const keys = env.ACCESS_JWKS ?? (env.ACCESS_TEAM_DOMAIN ? await fetchJwks(env.ACCESS_TEAM_DOMAIN) : []);
  const matchingKeys = header.kid ? keys.filter((k) => (k as { kid?: string }).kid === header.kid) : keys;
  const signingInput = `${headerPart}.${payloadPart}`;

  for (const jwk of matchingKeys) {
    if (await verifySignature(signingInput, signaturePart, header.alg, jwk)) return email;
  }

  // Retry once with refreshed JWKS on key rotation (when not using injected test keys).
  if (!env.ACCESS_JWKS && env.ACCESS_TEAM_DOMAIN) {
    const refreshed = await fetchJwks(env.ACCESS_TEAM_DOMAIN, true);
    const refreshedMatches = header.kid ? refreshed.filter((k) => (k as { kid?: string }).kid === header.kid) : refreshed;
    for (const jwk of refreshedMatches) {
      if (await verifySignature(signingInput, signaturePart, header.alg, jwk)) return email;
    }
  }

  return null;
}

/**
 * Guard for all `/api/superadmin/*` routes (spec 27).
 * Verifies the Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`) and checks the email against
 * `SUPERADMIN_EMAILS`. Any failure responds 404 `NOT_FOUND` so the API never reveals its existence.
 * In local dev only, `SUPERADMIN_DEV_EMAIL` bypasses JWT verification.
 */
export const requireSuperadmin: SuperadminGuardedMiddleware = Object.assign(
  createMiddleware<AppEnv>(async (c, next) => {
    const devEmail = c.env.SUPERADMIN_DEV_EMAIL?.trim().toLowerCase();
    // The bypass only works against a local auth origin, so a stray secret in staging or prod never opens the panel.
    if (devEmail && isLocalOrigin(c.env.BETTER_AUTH_URL)) {
      c.set("superadmin", { email: devEmail });
      await next();
      return;
    }

    const token = c.req.header("Cf-Access-Jwt-Assertion")?.trim();
    if (!token) return notFound(c);

    const email = await verifyAccessJwt(token, c.env, Date.now());
    if (!email) return notFound(c);

    c.set("superadmin", { email });
    await next();
  }),
  { guard: { kind: "superadmin" } as const },
);
