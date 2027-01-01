import { Hono } from "hono";
import { whatsappAutoSendSchema, whatsappConnectSchema, whatsappQrStartSchema } from "@menucito/shared";
import type { AppEnv } from "../env";
import { requireMember, requirePermission } from "../middleware/require-member";
import { requireSession } from "../middleware/require-session";
import { whatsappIntegrationsFor } from "../services/integrations";
import { whatsappQrServiceFor } from "../services/whatsapp-qr";
import { domainErrorHandler, parseJsonBody } from "./http";
import { requirePlanFeature } from "../middleware/require-plan-feature";

export const integrationsRoutes = new Hono<AppEnv>()
  .use("*", requireSession, requireMember, requirePlanFeature("customers"))

  .get("/whatsapp", requirePermission("integrations.view"), async (c) => {
    return c.json(await whatsappIntegrationsFor(c.env).get(c.get("member").restaurantId));
  })

  .post("/whatsapp/connect", requirePermission("integrations.edit"), async (c) => {
    const body = await parseJsonBody(c, whatsappConnectSchema);
    if ("response" in body) return body.response;
    const connection = await whatsappIntegrationsFor(c.env).connect(c.get("member").restaurantId, body.data);
    return c.json({ connection }, 201);
  })

  .post("/whatsapp/use-as-local", requirePermission("integrations.edit"), async (c) => {
    return c.json(await whatsappIntegrationsFor(c.env).useAsLocalWhatsapp(c.get("member").restaurantId));
  })

  .patch("/whatsapp", requirePermission("integrations.edit"), async (c) => {
    const body = await parseJsonBody(c, whatsappAutoSendSchema);
    if ("response" in body) return body.response;
    return c.json(await whatsappIntegrationsFor(c.env).setAutoSend(c.get("member").restaurantId, body.data));
  })

  .delete("/whatsapp", requirePermission("integrations.edit"), async (c) => {
    return c.json(await whatsappIntegrationsFor(c.env).disconnect(c.get("member").restaurantId));
  })

  // WhatsApp by QR (spec 29a). The QR and the code give access to the account: they are never cached.
  .post("/whatsapp/qr", requirePermission("integrations.edit"), async (c) => {
    const body = await parseJsonBody(c, whatsappQrStartSchema);
    if ("response" in body) return body.response;
    c.header("Cache-Control", "no-store");
    return c.json(await whatsappQrServiceFor(c.env).start(c.get("member").restaurantId, body.data));
  })

  .get("/whatsapp/qr", requirePermission("integrations.edit"), async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await whatsappQrServiceFor(c.env).status(c.get("member").restaurantId));
  })

  .patch("/whatsapp/qr", requirePermission("integrations.edit"), async (c) => {
    const body = await parseJsonBody(c, whatsappAutoSendSchema);
    if ("response" in body) return body.response;
    const { restaurantId } = c.get("member");
    await whatsappQrServiceFor(c.env).setAutoSend(restaurantId, body.data.autoSend);
    return c.json(await whatsappIntegrationsFor(c.env).get(restaurantId));
  })

  .delete("/whatsapp/qr", requirePermission("integrations.edit"), async (c) => {
    const { restaurantId } = c.get("member");
    await whatsappQrServiceFor(c.env).disconnect(restaurantId);
    return c.json(await whatsappIntegrationsFor(c.env).get(restaurantId));
  })

  .onError(domainErrorHandler("integrations"));
