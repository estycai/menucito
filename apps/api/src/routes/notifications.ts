import { Hono } from "hono";
import type { AppEnv } from "../env";
import { allowAnyMember, requireMember } from "../middleware/require-member";
import { requireSession } from "../middleware/require-session";
import { notificationsServiceFor } from "../services/notifications";
import { domainErrorHandler } from "./http";

/** The bell (spec 29a). Any member may ask; the service only returns the types their permissions allow. */
export const notificationsRoutes = new Hono<AppEnv>()
  .use("*", requireSession, requireMember)

  .get("/", allowAnyMember, async (c) => c.json(await notificationsServiceFor(c.env.DB).list(c.get("member"))))

  .post("/read", allowAnyMember, async (c) => c.json(await notificationsServiceFor(c.env.DB).markRead(c.get("member"))))

  .onError(domainErrorHandler("notifications"));
