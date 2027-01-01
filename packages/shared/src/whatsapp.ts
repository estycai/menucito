import { z } from "zod";
import type { OrderMessageTargetStatus, OrderMessageTemplate } from "./order-messages";
import { normalizeArWhatsapp } from "./restaurant";
import type { WhatsappQrSession } from "./whatsapp-qr";

/**
 * WhatsApp notices (change 17b). Sale Comanda only sends free-form text messages while Meta's 24-hour
 * customer service window is open; no templates are used. `whatsappWindowOpen` is the single pure
 * rule the API and the admin share.
 */

export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;

export const WHATSAPP_CONNECTION_STATUSES = ["connected", "disconnected", "error"] as const;
export type WhatsappConnectionStatus = (typeof WHATSAPP_CONNECTION_STATUSES)[number];

/** How the notice left: a free-form text by Meta, or the employee sending it by hand. */
export const WHATSAPP_NOTIFICATION_CHANNELS = ["text", "manual"] as const;
export type WhatsappNotificationChannel = (typeof WHATSAPP_NOTIFICATION_CHANNELS)[number];

export const WHATSAPP_NOTIFICATION_STATUSES = [
  "sending",
  "sent",
  "delivered",
  "read",
  "failed",
  "skipped",
  "pending_manual",
] as const;
export type WhatsappNotificationStatus = (typeof WHATSAPP_NOTIFICATION_STATUSES)[number];

export const WHATSAPP_NOTIFICATION_STATUS_LABELS: Readonly<Record<WhatsappNotificationStatus, string>> = {
  sending: "Enviando",
  sent: "Enviado",
  delivered: "Entregado",
  read: "Leído",
  failed: "Falló",
  skipped: "Omitido",
  pending_manual: "Pendiente de enviar",
};

/** Statuses of a notice that did not go out: a failure, or one only a person can send. */
export type PendingNoticeStatus = "failed" | "pending_manual";

/** Notice of the order's current status that did not go out: the order offers "Avisar" (spec 29a). */
export interface PendingNotice {
  status: PendingNoticeStatus;
  /** Text already built, what "Avisar" opens in WhatsApp. */
  body: string;
  /** Last time someone opened WhatsApp with it; nobody knows whether it was sent. */
  openedAt: number | null;
}

/** By QR a notice waits 10 minutes at most; past this nobody is going to say how it ended. */
const SENDING_LIFETIME_MS = 12 * 60 * 1000;

/** The status that offers "Avisar", or `null` when the notice went out or is still on its way. */
export function unsentNoticeStatus(status: string, updatedAt: number, now: number): PendingNoticeStatus | null {
  if (status === "failed" || status === "pending_manual") return status;
  return status === "sending" && now - updatedAt > SENDING_LIFETIME_MS ? "pending_manual" : null;
}

export const WHATSAPP_MESSAGES = {
  unavailable: "WhatsApp no está disponible en este entorno",
  notConnected: "WhatsApp no está conectado",
  connectFailed: "No pudimos conectar WhatsApp. Probá de nuevo.",
  phoneInUse: "Ese número de WhatsApp ya está conectado en otro local",
  notificationNotFound: "Aviso no encontrado",
  invalidLocalNumber: "Ese número no se puede usar como WhatsApp del local",
} as const;

/**
 * The local's WhatsApp (`549…`) for a connected number, or `null` when it is not Argentine (Meta's test
 * numbers are from the US). Customers write to the local's WhatsApp when they order, and Meta opens the
 * free 24-hour window only for that number, so notices need both to be the same.
 */
export function localWhatsappFor(displayPhone: string): string | null {
  const digits = displayPhone.replace(/\D/g, "");
  return digits.startsWith("54") ? normalizeArWhatsapp(digits) : null;
}

/**
 * The local's WhatsApp for "Usar WhatsApp Business": an Argentine number as `549…`, any other as its
 * international digits (8 to 15), which `wa.me` accepts too. Only an explicit choice of the local uses a
 * foreign number; connecting syncs Argentine numbers only (`localWhatsappFor`).
 */
export function anyLocalWhatsappFor(displayPhone: string): string | null {
  const argentine = localWhatsappFor(displayPhone);
  if (argentine) return argentine;
  const digits = displayPhone.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

/** Body of `POST /api/integrations/whatsapp/connect` (what Embedded Signup returns). */
export const whatsappConnectSchema = z.object({
  code: z.string(WHATSAPP_MESSAGES.connectFailed).trim().min(1, WHATSAPP_MESSAGES.connectFailed),
  wabaId: z.string(WHATSAPP_MESSAGES.connectFailed).trim().min(1, WHATSAPP_MESSAGES.connectFailed),
  /**
   * Coexistence onboarding (`FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`) may report only the WABA; the
   * API then reads the number from it.
   */
  phoneNumberId: z.string().trim().min(1).optional(),
  /** The number comes from the WhatsApp Business app: Meta already registered it. */
  coexistence: z.boolean().optional(),
});

export type WhatsappConnectInput = z.infer<typeof whatsappConnectSchema>;

/** Body of `PATCH /api/integrations/whatsapp`. */
export const whatsappAutoSendSchema = z.object({ autoSend: z.boolean() });

export type WhatsappAutoSendInput = z.infer<typeof whatsappAutoSendSchema>;

/** Connection of the local, as the admin shows it. */
export interface WhatsappConnection {
  status: WhatsappConnectionStatus;
  /** Normalized digits (`549…`). */
  displayPhone: string;
  displayName: string;
  businessVerified: boolean;
  /** The local can keep using WhatsApp Business on the phone. */
  coexistence: boolean;
  autoSend: boolean;
  /** Text from Meta when `status` is `error`. */
  statusDetail: string | null;
  connectedAt: number | null;
}

/** Avisos of the last 30 days: sent, free (text) and failed. */
export interface WhatsappStats {
  sent: number;
  free: number;
  failed: number;
}

/** `GET /api/integrations/whatsapp`: Meta (`connection`) and QR; at most one of them is connected. */
export interface WhatsappIntegration {
  /** `false` when this environment has no Meta app. */
  metaAvailable: boolean;
  /** `false` when this environment has no QR server. */
  qrAvailable: boolean;
  qrSession: WhatsappQrSession | null;
  connection: WhatsappConnection | null;
  stats: WhatsappStats;
  /** The local's WhatsApp (`549…`), where customers send their orders. */
  localWhatsapp: string;
}

/** One notice of an order and a transition, as the detail history shows it. */
export interface WhatsappNotification {
  id: string;
  orderId: string;
  targetStatus: OrderMessageTargetStatus;
  channel: WhatsappNotificationChannel;
  status: WhatsappNotificationStatus;
  /** Text already built: what "Avisar" opens and what was sent. */
  body: string;
  errorCode: string | null;
  errorMessage: string | null;
  waMessageId: string | null;
  /** Last time "Avisar" opened WhatsApp with this text. */
  openedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface WhatsappNotificationList {
  notifications: WhatsappNotification[];
}

/** What the orders screen needs to know whether a status change sends a notice by itself. */
export interface WhatsappNoticeConfig {
  available: boolean;
  connected: boolean;
  /** It was working and stopped by itself: the orders screen says so. */
  disconnected: boolean;
  autoSend: boolean;
  /** Meta only allows a free notice within 24 hours of the customer's last message. By QR there is no such rule. */
  needsRecentMessage: boolean;
  templates: OrderMessageTemplate[];
}

/**
 * Whether Meta's customer service window is open: the customer wrote to the store less than 24 hours
 * ago. `false` when there is no inbound message yet.
 */
export function whatsappWindowOpen(lastInboundAt: number | null | undefined, now: number): boolean {
  return lastInboundAt != null && now - lastInboundAt < WHATSAPP_WINDOW_MS;
}

/** `https://wa.me/<phone>?text=<body>`: the hand-off a person sends. */
export function whatsappManualUrl(phone: string, body: string): string {
  return `https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(body)}`;
}
