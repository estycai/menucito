import type { WhatsappQrLink, WhatsappQrMessageRequest } from "@menucito/shared";
import type { Env } from "../env";
import { WhatsappQrFullError, WhatsappQrServerError } from "../services/errors";
import { signedQrHeaders } from "./qr-signature";

/** A machine running `apps/whatsapp`. */
export interface WhatsappQrServer {
  id: string;
  url: string;
  /** How many linked numbers it holds. */
  capacity: number;
}

/** Calls to those machines. Any failure to answer is a `WhatsappQrServerError`. */
export interface WhatsappQrClient {
  start(server: WhatsappQrServer, restaurantId: string, phone?: string): Promise<WhatsappQrLink>;
  view(server: WhatsappQrServer, restaurantId: string): Promise<WhatsappQrLink>;
  /** Unlinks the device from the phone and forgets the session. */
  stop(server: WhatsappQrServer, restaurantId: string): Promise<void>;
  /** `false` when the number is not connected there. */
  send(server: WhatsappQrServer, restaurantId: string, message: WhatsappQrMessageRequest): Promise<boolean>;
}

/** The configured servers; none without the secret or with a malformed value. */
export function whatsappQrServers(env: Pick<Env, "WHATSAPP_QR_SERVERS" | "WHATSAPP_QR_SECRET">): WhatsappQrServer[] {
  if (!env.WHATSAPP_QR_SERVERS || !env.WHATSAPP_QR_SECRET) return [];
  try {
    const parsed = JSON.parse(env.WHATSAPP_QR_SERVERS) as Partial<WhatsappQrServer>[];
    return parsed.flatMap(({ id, url, capacity }) =>
      id && url && capacity ? [{ id, url: url.replace(/\/+$/, ""), capacity }] : [],
    );
  } catch {
    console.error("[whatsapp-qr] WHATSAPP_QR_SERVERS is not a valid JSON list");
    return [];
  }
}

export function createWhatsappQrClient(secret: string): WhatsappQrClient {
  async function request(server: WhatsappQrServer, method: string, path: string, data?: unknown, timeoutMs = 10_000) {
    const body = data === undefined ? "" : JSON.stringify(data);
    try {
      return await fetch(`${server.url}${path}`, {
        method,
        headers: { "content-type": "application/json", ...(await signedQrHeaders(secret, method, path, body)) },
        body: body || undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      console.error(`[whatsapp-qr] server ${server.id} did not answer`, error instanceof Error ? error.message : "");
      throw new WhatsappQrServerError();
    }
  }

  function refuse(server: WhatsappQrServer, response: Response): never {
    console.error(`[whatsapp-qr] server ${server.id} answered ${response.status}`);
    throw new WhatsappQrServerError();
  }

  return {
    async start(server, restaurantId, phone) {
      const response = await request(server, "POST", `/sessions/${restaurantId}/start`, { phone });
      if (response.status === 503) throw new WhatsappQrFullError();
      return response.ok ? response.json() : refuse(server, response);
    },
    async view(server, restaurantId) {
      const response = await request(server, "GET", `/sessions/${restaurantId}`);
      return response.ok ? response.json() : refuse(server, response);
    },
    async stop(server, restaurantId) {
      const response = await request(server, "DELETE", `/sessions/${restaurantId}`, undefined, 15_000);
      if (!response.ok) refuse(server, response);
    },
    async send(server, restaurantId, message) {
      const response = await request(server, "POST", `/sessions/${restaurantId}/messages`, message);
      if (response.status === 409) return false;
      return response.ok || refuse(server, response);
    },
  };
}
