import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { whatsappQrEventSchema } from "@menucito/shared";
import type { AppEnv } from "../env";
import { validMercadoPagoSignature } from "../mercadopago";
import { createWhatsappRepository } from "../repositories/whatsapp";
import { billingServiceFor } from "../services/billing";
import { notificationsServiceFor } from "../services/notifications";
import { whatsappQrServiceFor } from "../services/whatsapp-qr";
import { createWhatsappWebhookService, validWebhookSignature } from "../services/whatsapp-webhook";
import { QR_SIGNATURE_HEADER, QR_TIMESTAMP_HEADER, validQrSignature } from "../whatsapp/qr-signature";
import { errorResponse, parseJsonBody } from "./http";

/** Meta payloads are small; the cap keeps an unauthenticated caller from buffering megabytes. */
const webhookBodyLimit = bodyLimit({
  maxSize: 1024 * 1024,
  onError: (c) => errorResponse(c as Context<AppEnv>, 413, "BODY_TOO_LARGE", "El cuerpo supera el límite permitido"),
});

/**
 * Public webhooks of Meta (WhatsApp), our WhatsApp by QR servers and Mercado Pago (plan billing). They carry no member guard: Meta calls them with the app secret's
 * signature, and the verification GET answers with the configured token.
 */
export const whatsappWebhookRoutes = new Hono<AppEnv>()
  .get("/whatsapp", (c) => {
    const verifyToken = c.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    if (!verifyToken) return errorResponse(c, 503, "WHATSAPP_UNAVAILABLE", "WhatsApp no está disponible");
    const mode = c.req.query("hub.mode");
    const token = c.req.query("hub.verify_token");
    const challenge = c.req.query("hub.challenge") ?? "";
    if (mode === "subscribe" && token === verifyToken) return c.text(challenge);
    return errorResponse(c, 403, "FORBIDDEN", "Verificación inválida");
  })

  .post("/whatsapp", webhookBodyLimit, async (c) => {
    const secret = c.env.META_APP_SECRET;
    if (!secret) return errorResponse(c, 503, "WHATSAPP_UNAVAILABLE", "WhatsApp no está disponible");
    const rawBody = await c.req.text();
    if (!(await validWebhookSignature(rawBody, c.req.header("X-Hub-Signature-256"), secret))) {
      return errorResponse(c, 401, "UNAUTHORIZED", "Firma inválida");
    }
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return errorResponse(c, 400, "VALIDATION_ERROR", "JSON inválido");
    }
    // Answer 200 at once: Meta retries for up to 7 days, and the work is idempotent.
    const task = createWhatsappWebhookService(
      createWhatsappRepository(c.env.DB),
      notificationsServiceFor(c.env.DB),
    ).process(payload);
    try {
      c.executionCtx.waitUntil(task);
    } catch {
      // No execution context (unit tests): await it instead.
      await task;
    }
    return c.text("ok");
  })

  /**
   * Events of `apps/whatsapp` (spec 29a), signed with the shared secret. The answer matters: it tells the server
   * whether to keep the session. A failure answers 500 and the server sends the event again.
   */
  .post("/whatsapp-qr", webhookBodyLimit, async (c) => {
    const secret = c.env.WHATSAPP_QR_SECRET;
    if (!secret) return errorResponse(c, 503, "WHATSAPP_QR_UNAVAILABLE", "WhatsApp por QR no está disponible");
    const valid = await validQrSignature(secret, {
      method: "POST",
      path: new URL(c.req.url).pathname,
      body: await c.req.text(),
      timestamp: c.req.header(QR_TIMESTAMP_HEADER),
      signature: c.req.header(QR_SIGNATURE_HEADER),
    });
    if (!valid) return errorResponse(c, 401, "UNAUTHORIZED", "Firma inválida");
    const body = await parseJsonBody(c, whatsappQrEventSchema);
    if ("response" in body) return body.response;
    return c.json(await whatsappQrServiceFor(c.env).handleEvent(body.data));
  })

  /**
   * Mercado Pago notifications of subscriptions (21c): `subscription_preapproval` and
   * `subscription_authorized_payment`. Signed with `x-signature`; the resource is then read from the
   * API, never from the body. A failure answers 500 so Mercado Pago retries.
   */
  .post("/mercadopago", webhookBodyLimit, async (c) => {
    const secret = c.env.MP_WEBHOOK_SECRET;
    if (!secret) return errorResponse(c, 503, "BILLING_UNAVAILABLE", "El cobro no está disponible por ahora");
    let payload: { type?: unknown; data?: { id?: unknown } };
    try {
      payload = JSON.parse((await c.req.text()) || "{}");
    } catch {
      return errorResponse(c, 400, "VALIDATION_ERROR", "JSON inválido");
    }
    const dataId = c.req.query("data.id") ?? (payload.data?.id === undefined ? undefined : String(payload.data.id));
    const type = c.req.query("type") ?? (typeof payload.type === "string" ? payload.type : "");
    const valid = await validMercadoPagoSignature(
      { signature: c.req.header("x-signature"), requestId: c.req.header("x-request-id"), dataId },
      secret,
    );
    if (!valid || !dataId) return errorResponse(c, 401, "UNAUTHORIZED", "Firma inválida");
    await billingServiceFor(c.env).handleNotification(type, dataId);
    return c.text("ok");
  });
