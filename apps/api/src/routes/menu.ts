import { Hono } from "hono";
import { menuExportSchema, menuImportSchema, transferTargetsQuerySchema } from "@menucito/shared";
import type { AppEnv } from "../env";
import { requireMember, requirePermission } from "../middleware/require-member";
import { requireSession } from "../middleware/require-session";
import { menuTransferServiceFor } from "../services/menu-transfer";
import { domainErrorHandler, parseJsonBody, parseQuery } from "./http";

/** Cross-locale menu transfers: targets discovery, import into active locale and export to other locales. */
export const menuRoutes = new Hono<AppEnv>()
  .use("*", requireSession, requireMember)

  .get("/transfer-targets", requirePermission("menu.view"), async (c) => {
    const query = parseQuery(c, transferTargetsQuerySchema);
    if ("response" in query) return query.response;
    return c.json(
      await menuTransferServiceFor(c.env.DB, c.env.MEDIA).listTransferTargets(c.get("member"), query.data.productId),
    );
  })

  .post("/import", requirePermission("menu.edit"), async (c) => {
    const body = await parseJsonBody(c, menuImportSchema);
    if ("response" in body) return body.response;
    return c.json(await menuTransferServiceFor(c.env.DB, c.env.MEDIA).importMenu(c.get("member"), body.data));
  })

  .post("/export", requirePermission("menu.edit"), async (c) => {
    const body = await parseJsonBody(c, menuExportSchema);
    if ("response" in body) return body.response;
    return c.json(await menuTransferServiceFor(c.env.DB, c.env.MEDIA).exportMenu(c.get("member"), body.data));
  })

  .onError(domainErrorHandler("menu"));
