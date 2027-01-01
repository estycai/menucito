import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Both directions sign `timestamp\nmethod\npath\nbody` with HMAC-SHA256 and the shared secret. The API has the
 * same rule in `apps/api/src/whatsapp/qr-signature.ts`.
 */

export const TIMESTAMP_HEADER = "x-qr-timestamp";
export const SIGNATURE_HEADER = "x-qr-signature";
const MAX_SKEW_MS = 5 * 60 * 1000;

export function sign(secret: string, timestamp: string, method: string, path: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}\n${method}\n${path}\n${body}`).digest("hex");
}

export function signedHeaders(
  secret: string,
  method: string,
  path: string,
  body: string,
  now = Date.now(),
): Record<string, string> {
  const timestamp = String(now);
  return { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: sign(secret, timestamp, method, path, body) };
}

export function validSignature(
  secret: string,
  request: { method: string; path: string; body: string; timestamp?: string; signature?: string },
  now = Date.now(),
): boolean {
  const { timestamp, signature } = request;
  if (!timestamp || !signature || !(Math.abs(now - Number(timestamp)) <= MAX_SKEW_MS)) return false;
  const expected = Buffer.from(sign(secret, timestamp, request.method, request.path, request.body));
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}
