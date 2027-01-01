/**
 * Signature of the requests between the API and `apps/whatsapp`, both ways: HMAC-SHA256 of
 * `timestamp\nmethod\npath\nbody`. The service has the same rule in `apps/whatsapp/src/signature.ts`.
 */

export const QR_TIMESTAMP_HEADER = "x-qr-timestamp";
export const QR_SIGNATURE_HEADER = "x-qr-signature";
const MAX_SKEW_MS = 5 * 60 * 1000;

const encoder = new TextEncoder();

const importKey = (secret: string, usage: "sign" | "verify") =>
  crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);

const payload = (timestamp: string, method: string, path: string, body: string) =>
  encoder.encode(`${timestamp}\n${method}\n${path}\n${body}`);

export async function signedQrHeaders(
  secret: string,
  method: string,
  path: string,
  body: string,
  now = Date.now(),
): Promise<Record<string, string>> {
  const timestamp = String(now);
  const signature = await crypto.subtle.sign("HMAC", await importKey(secret, "sign"), payload(timestamp, method, path, body));
  const hex = Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { [QR_TIMESTAMP_HEADER]: timestamp, [QR_SIGNATURE_HEADER]: hex };
}

export async function validQrSignature(
  secret: string,
  request: { method: string; path: string; body: string; timestamp?: string; signature?: string },
  now = Date.now(),
): Promise<boolean> {
  const { timestamp, signature } = request;
  if (!timestamp || !signature || !/^[0-9a-f]{64}$/.test(signature)) return false;
  if (!(Math.abs(now - Number(timestamp)) <= MAX_SKEW_MS)) return false;
  const bytes = Uint8Array.from(signature.match(/../g)!, (pair) => parseInt(pair, 16));
  // `verify` compares in constant time.
  return crypto.subtle.verify(
    "HMAC",
    await importKey(secret, "verify"),
    bytes,
    payload(timestamp, request.method, request.path, request.body),
  );
}
