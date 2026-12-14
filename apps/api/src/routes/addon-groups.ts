import { Hono } from "hono";
import {
  addonGroupInputSchema,
  reorderAddonGroupsSchema,
  toggleAddonGroupVisibleSchema,
} from "@menucito/shared";
import type { AppEnv } from "../env";
import { requireMember, requirePermission } from "../middleware/require-member";
import { requireSession } from "../middleware/require-session";
import { addonGroupsServiceFor } from "../services/addon-groups";
import { domainErrorHandler, parseJsonBody } from "./http";

/** Addon groups of the session's restaurant (spec 23b). */
export const addonGroupsRoutes = new Hono<AppEnv>()
  .use("*", requireSession, requireMember)

  .get("/", requirePermission("menu.view"), async (c) => {
    const groups = await addonGroupsServiceFor(c.env.DB).list(c.get("member").restaurantId);
    return c.json({ groups });
  })

  .post("/", requirePermission("menu.edit"), async (c) => {
    const body = await parseJsonBody(c, addonGroupInputSchema);
    if ("response" in body) return body.response;
    const group = await addonGroupsServiceFor(c.env.DB).create(c.get("member").restaurantId, body.data);
    return c.json(group, 201);
  })

  .put("/order", requirePermission("menu.edit"), async (c) => {
    const body = await parseJsonBody(c, reorderAddonGroupsSchema);
    if ("response" in body) return body.response;
    await addonGroupsServiceFor(c.env.DB).reorder(c.get("member").restaurantId, body.data);
    return c.body(null, 204);
  })

  .put("/:id", requirePermission("menu.edit"), async (c) => {
    const body = await parseJsonBody(c, addonGroupInputSchema);
    if ("response" in body) return body.response;
    const group = await addonGroupsServiceFor(c.env.DB).update(
      c.get("member").restaurantId,
      c.req.param("id"),
      body.data,
    );
    return c.json(group);
  })

  .post("/:id/duplicate", requirePermission("menu.edit"), async (c) => {
    const group = await addonGroupsServiceFor(c.env.DB).duplicate(c.get("member").restaurantId, c.req.param("id"));
    return c.json(group, 201);
  })

  .patch("/:id/visible", requirePermission("menu.edit"), async (c) => {
    const body = await parseJsonBody(c, toggleAddonGroupVisibleSchema);
    if ("response" in body) return body.response;
    const group = await addonGroupsServiceFor(c.env.DB).setVisible(
      c.get("member").restaurantId,
      c.req.param("id"),
      body.data.visible,
    );
    return c.json(group);
  })

  .delete("/:id", requirePermission("menu.edit"), async (c) => {
    await addonGroupsServiceFor(c.env.DB).remove(c.get("member").restaurantId, c.req.param("id"));
    return c.body(null, 204);
  })

  .onError(domainErrorHandler("addon-groups"));
