import { Hono } from "hono";
import { billingCheckoutSchema } from "@menucito/shared";
import type { AppEnv } from "../env";
import { requireMember, requireOwner } from "../middleware/require-member";
import { requireSession } from "../middleware/require-session";
import { billingServiceFor } from "../services/billing";
import { domainErrorHandler, parseJsonBody } from "./http";

/** Plan billing with Mercado Pago (change 21c). Owner only: the plan is not a permission anyone can be given. */
export const billingRoutes = new Hono<AppEnv>()
  .use("*", requireSession, requireMember)

  .get("/", requireOwner, async (c) => {
    return c.json(await billingServiceFor(c.env).summary(c.get("member").accountId));
  })

  .post("/checkout", requireOwner, async (c) => {
    const body = await parseJsonBody(c, billingCheckoutSchema);
    if ("response" in body) return body.response;
    return c.json(await billingServiceFor(c.env).checkout(c.get("member").accountId, body.data), 201);
  })

  .post("/cancel", requireOwner, async (c) => {
    await billingServiceFor(c.env).cancel(c.get("member").accountId);
    return c.json(await billingServiceFor(c.env).summary(c.get("member").accountId));
  })

  .onError(domainErrorHandler("billing"));
