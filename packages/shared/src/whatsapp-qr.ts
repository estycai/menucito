import { z } from "zod";
import { normalizeArWhatsapp } from "./restaurant";

/**
 * WhatsApp by QR (spec 29a, part 2): a linked device kept open by `apps/whatsapp`. This file is the contract
 * between the admin, the API and that service, which imports only the types.
 */

export const WHATSAPP_QR_MESSAGES = {
  unavailable: "WhatsApp por QR no está disponible por ahora",
  full: "No hay lugar por ahora para conectar por QR. Probá con WhatsApp Business.",
  serverDown: "No pudimos hablar con el servicio de WhatsApp. Probá de nuevo en un rato.",
  invalidPhone: "Escribí el número con código de área, por ejemplo 11 5555 1234",
} as const;

export const WHATSAPP_QR_SESSION_STATUSES = ["linking", "connected", "disconnected", "restricted"] as const;
export type WhatsappQrSessionStatus = (typeof WHATSAPP_QR_SESSION_STATUSES)[number];

/** Session of the local, as stored by the API. */
export interface WhatsappQrSession {
  status: WhatsappQrSessionStatus;
  /** Digits of the linked number; `null` until it links for the first time. */
  phone: string | null;
  /** Why it is not working, ready to show. */
  statusDetail: string | null;
  autoSend: boolean;
  connectedAt: number | null;
}

/** Live state of the link in the service. `stopped` needs a person to start again. */
export type WhatsappQrLinkState =
  | "idle"
  | "starting"
  | "qr"
  | "code"
  | "pairing"
  | "connected"
  | "reconnecting"
  | "stopped";

/** `expired`: nobody scanned. `gone`: the API no longer has this session. */
export type WhatsappQrLinkError =
  | "expired"
  | "failed"
  | "code_refused"
  | "passkey"
  | "in_use"
  | "logged_out"
  | "replaced"
  | "restricted"
  | "gone";

export interface WhatsappQrLink {
  state: WhatsappQrLinkState;
  /** PNG data URL. It gives access to the account: never store or log it. */
  qr: string | null;
  /** 8 characters, same care as `qr`. */
  code: string | null;
  /** When the current QR stops working. */
  expiresAt: number | null;
  error: WhatsappQrLinkError | null;
}

/** `GET` and `POST /api/integrations/whatsapp/qr`. */
export interface WhatsappQrStatus {
  session: WhatsappQrSession | null;
  link: WhatsappQrLink;
}

/** Body of `POST /api/integrations/whatsapp/qr`: with a phone it links by code, without it by QR. */
export const whatsappQrStartSchema = z.object({
  phone: z
    .string()
    .trim()
    .transform((value, ctx) => {
      const phone = normalizeArWhatsapp(value);
      if (!phone) {
        ctx.addIssue({ code: "custom", message: WHATSAPP_QR_MESSAGES.invalidPhone });
        return z.NEVER;
      }
      return phone;
    })
    .optional(),
});
export type WhatsappQrStartInput = z.infer<typeof whatsappQrStartSchema>;

const eventBase = { serverId: z.string().min(1), restaurantId: z.string().min(1), at: z.number().int().positive() };
const phoneDigits = z.string().regex(/^\d{8,15}$/);

/** What the service reports to `POST /api/webhooks/whatsapp-qr`. Every event can arrive more than once. */
export const whatsappQrEventSchema = z.discriminatedUnion("type", [
  z.object({ ...eventBase, type: z.literal("connected"), phone: phoneDigits }),
  z.object({
    ...eventBase,
    type: z.literal("disconnected"),
    reason: z.enum(["network", "logged_out", "replaced", "refused"]),
  }),
  z.object({ ...eventBase, type: z.literal("restricted") }),
  z.object({ ...eventBase, type: z.literal("inbound"), phone: phoneDigits }),
  z.object({
    ...eventBase,
    type: z.literal("message_status"),
    jobId: z.string().min(1),
    /** `expired`: it waited too long. `unknown`: nobody can tell whether it went out. Both end in "Avisar". */
    status: z.enum(["sent", "delivered", "read", "failed", "expired", "unknown"]),
    errorCode: z.string().nullable(),
  }),
]);
export type WhatsappQrEvent = z.infer<typeof whatsappQrEventSchema>;
export type WhatsappQrDisconnectReason = Extract<WhatsappQrEvent, { type: "disconnected" }>["reason"];
export type WhatsappQrMessageStatus = Extract<WhatsappQrEvent, { type: "message_status" }>["status"];

/**
 * Answer to an event. With `accepted: false` the service unlinks the device and forgets the session.
 * `recorded` tells whether an inbound phone belongs to a customer.
 */
export interface WhatsappQrEventReply {
  accepted: boolean;
  reason?: "in_use" | "gone";
  recorded?: boolean;
}

/** One message the API asks the service to send. `jobId` makes a repeated request harmless. */
export interface WhatsappQrMessageRequest {
  jobId: string;
  phone: string;
  body: string;
}
