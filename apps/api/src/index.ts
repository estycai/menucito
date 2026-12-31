import { Hono } from "hono";
import { createAuth } from "./auth";
import type { AppEnv } from "./env";
import { addonGroupsRoutes } from "./routes/addon-groups";
import { billingRoutes } from "./routes/billing";
import { cashRoutes } from "./routes/cash";
import { categoriesRoutes } from "./routes/categories";
import { couponsRoutes } from "./routes/coupons";
import { couriersRoutes } from "./routes/couriers";
import { customerTagsRoutes } from "./routes/customer-tags";
import { customersRoutes } from "./routes/customers";
import { deliveriesRoutes } from "./routes/deliveries";
import { integrationsRoutes } from "./routes/integrations";
import { mediaRoutes } from "./routes/media";
import { membersRoutes } from "./routes/members";
import { menuRoutes } from "./routes/menu";
import { notificationsRoutes } from "./routes/notifications";
import { orderMessagesRoutes } from "./routes/order-messages";
import { ordersRoutes } from "./routes/orders";
import { productsRoutes } from "./routes/products";
import { publicRoutes } from "./routes/public";
import { reportsRoutes } from "./routes/reports";
import { restaurantsRoutes } from "./routes/restaurants";
import { rolesRoutes } from "./routes/roles";
import { superadminRoutes } from "./routes/superadmin";
import { supportRoutes } from "./routes/support";
import { whatsappWebhookRoutes } from "./routes/webhooks";
import { billingServiceFor } from "./services/billing";
import { notificationsServiceFor } from "./services/notifications";

const app = new Hono<AppEnv>();

app.get("/health", (c) => c.json({ status: "ok" }));

app.on(["GET", "POST"], "/api/auth/*", (c) => {
  let waitUntil: ((p: Promise<unknown>) => void) | undefined;
  try {
    const ctx = c.executionCtx;
    waitUntil = (p) => ctx.waitUntil(p);
  } catch {
    // No execution context (e.g. unit tests): background tasks are awaited instead.
  }
  return createAuth(c.env, { waitUntil }).handler(c.req.raw);
});

app.route("/api/restaurants", restaurantsRoutes);
app.route("/api/categories", categoriesRoutes);
app.route("/api/products", productsRoutes);
app.route("/api/addon-groups", addonGroupsRoutes);
app.route("/api/menu", menuRoutes);
app.route("/api/media", mediaRoutes);
app.route("/api/orders", ordersRoutes);
app.route("/api/order-messages", orderMessagesRoutes);
app.route("/api/notifications", notificationsRoutes);
app.route("/api/customers", customersRoutes);
app.route("/api/customer-tags", customerTagsRoutes);
app.route("/api/coupons", couponsRoutes);
app.route("/api/cash-sessions", cashRoutes);
app.route("/api/couriers", couriersRoutes);
app.route("/api/deliveries", deliveriesRoutes);
app.route("/api/members", membersRoutes);
app.route("/api/roles", rolesRoutes);
app.route("/api/reports", reportsRoutes);
app.route("/api/integrations", integrationsRoutes);
app.route("/api/billing", billingRoutes);
app.route("/api/webhooks", whatsappWebhookRoutes);
app.route("/api/public", publicRoutes);
app.route("/api/support", supportRoutes);
app.route("/api/superadmin", superadminRoutes);

/**
 * Daily cron (`triggers.crons` in wrangler.jsonc): plan expirations and "por vencer" emails (21c), and
 * deleting old bell notifications (29a).
 * Exported on the app so `app.request` keeps working in tests.
 */
export default Object.assign(app, {
  scheduled(_controller: ScheduledController, env: AppEnv["Bindings"], ctx: ExecutionContext) {
    ctx.waitUntil(
      billingServiceFor(env)
        .runDaily()
        .then((result) => console.log(`[billing:daily] ${JSON.stringify(result)}`)),
    );
    ctx.waitUntil(
      notificationsServiceFor(env.DB)
        .deleteOld()
        .then((deleted) => console.log(`[notifications:daily] deleted ${deleted}`)),
    );
  },
});
