import { createServer, type IncomingMessage } from "node:http";
import type { WhatsappQrMessageRequest } from "@menucito/shared";
import { SessionError, isSessionId, type Sessions } from "./sessions.ts";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, validSignature } from "./signature.ts";

const MAX_BODY_BYTES = 64 * 1024;
const ROUTE = /^\/sessions\/([^/]+)(\/start|\/messages)?$/;

interface Answer {
  status: number;
  body: unknown;
}

const failure = (status: number, code: string): Answer => ({ status, body: { error: { code } } });

async function readBody(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

function messageFrom(body: Record<string, unknown>): WhatsappQrMessageRequest | null {
  const { jobId, phone, body: message } = body;
  if (!text(jobId, 100) || !text(message, 8_000) || !text(phone, 15) || !/^\d{8,15}$/.test(phone)) return null;
  return { jobId, phone, body: message };
}

/** Only the API talks to this server, with every request signed. */
export function createHttpServer(sessions: Sessions, secret: string) {
  async function answer(request: IncomingMessage): Promise<Answer> {
    const method = request.method ?? "GET";
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (method === "GET" && path === "/health") return { status: 200, body: { status: "ok" } };

    const raw = await readBody(request);
    if (raw === null) return failure(413, "BODY_TOO_LARGE");
    const timestamp = request.headers[TIMESTAMP_HEADER] as string | undefined;
    const signature = request.headers[SIGNATURE_HEADER] as string | undefined;
    if (!validSignature(secret, { method, path, body: raw, timestamp, signature })) return failure(401, "UNAUTHORIZED");

    const [, id = "", action = ""] = ROUTE.exec(path) ?? [];
    if (!isSessionId(id)) return failure(404, "NOT_FOUND");
    let body: Record<string, unknown>;
    try {
      body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
    } catch {
      return failure(400, "VALIDATION_ERROR");
    }

    if (method === "GET" && !action) return { status: 200, body: sessions.view(id) };
    if (method === "DELETE" && !action) {
      await sessions.stop(id);
      return { status: 200, body: { status: "ok" } };
    }
    if (method === "POST" && action === "/start") {
      if (body.phone !== undefined && !(text(body.phone, 15) && /^\d{8,15}$/.test(body.phone))) {
        return failure(400, "VALIDATION_ERROR");
      }
      return { status: 200, body: await sessions.start(id, body.phone as string | undefined) };
    }
    if (method === "POST" && action === "/messages") {
      const message = messageFrom(body);
      if (!message) return failure(400, "VALIDATION_ERROR");
      sessions.enqueue(id, message);
      return { status: 202, body: { status: "queued" } };
    }
    return failure(404, "NOT_FOUND");
  }

  return createServer((request, response) => {
    void answer(request)
      .catch((error: unknown): Answer => {
        if (error instanceof SessionError) return failure(error.code === "FULL" ? 503 : 409, error.code);
        console.error("[whatsapp] request failed", error instanceof Error ? error.message : String(error));
        return failure(500, "INTERNAL_ERROR");
      })
      .then(({ status, body }) => {
        response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
        response.end(JSON.stringify(body));
      });
  });
}
