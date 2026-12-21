import { Hono } from "hono";
import {
  createManualPaymentSchema,
  createSupportSessionSchema,
  superadminAccountsQuerySchema,
  superadminAuditQuerySchema,
} from "@menucito/shared";
import type { AppEnv } from "../env";
import { requireSuperadmin } from "../middleware/require-superadmin";
import { auditServiceFor } from "../services/audit";
import { manualPlansServiceFor } from "../services/manual-plans";
import { superadminServiceFor } from "../services/superadmin";
import { supportSessionsServiceFor } from "../services/support-sessions";
import { domainErrorHandler, parseJsonBody, parseQuery } from "./http";

/**
 * Superadmin panel API (`/api/superadmin/*`, spec 27).
 * Every route declares `requireSuperadmin` (404 on any auth failure).
 */
export const superadminRoutes = new Hono<AppEnv>()
  .get("/accounts", requireSuperadmin, async (c) => {
    const query = parseQuery(c, superadminAccountsQuerySchema);
    if ("response" in query) return query.response;
    return c.json(await superadminServiceFor(c.env.DB, c.env.BETTER_AUTH_URL).listAccounts(query.data));
  })

  .get("/accounts/:id", requireSuperadmin, async (c) => {
    return c.json(await superadminServiceFor(c.env.DB, c.env.BETTER_AUTH_URL).getAccountDetail(c.req.param("id")));
  })

  .post("/accounts/:id/manual-payments", requireSuperadmin, async (c) => {
    const body = await parseJsonBody(c, createManualPaymentSchema);
    if ("response" in body) return body.response;
    const payment = await manualPlansServiceFor(c.env.DB).recordPayment(
      c.req.param("id"),
      body.data,
      c.get("superadmin").email,
    );
    return c.json(payment, 201);
  })

  .post("/support-sessions", requireSuperadmin, async (c) => {
    const body = await parseJsonBody(c, createSupportSessionSchema);
    if ("response" in body) return body.response;
    const created = await supportSessionsServiceFor(c.env.DB, c.env.BETTER_AUTH_URL).createGrant(
      body.data.restaurantId,
      c.get("superadmin").email,
    );
    return c.json(created, 201);
  })

  .get("/support-sessions", requireSuperadmin, async (c) => {
    const sessions = await supportSessionsServiceFor(c.env.DB, c.env.BETTER_AUTH_URL).listActive();
    return c.json({ sessions });
  })

  .delete("/support-sessions/:id", requireSuperadmin, async (c) => {
    await supportSessionsServiceFor(c.env.DB, c.env.BETTER_AUTH_URL).revoke(
      c.req.param("id"),
      c.get("superadmin").email,
    );
    return c.body(null, 204);
  })

  .get("/audit", requireSuperadmin, async (c) => {
    const query = parseQuery(c, superadminAuditQuerySchema);
    if ("response" in query) return query.response;
    return c.json(await auditServiceFor(c.env.DB).list(query.data));
  })

  .onError(domainErrorHandler("superadmin"));
