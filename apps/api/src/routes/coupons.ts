import { Hono } from "hono";
import {
  couponCustomersQuerySchema,
  couponListQuerySchema,
  couponMessageSchema,
  couponOrdersQuerySchema,
  createCouponSchema,
  markCouponOpenedSchema,
  offerCouponSchema,
  specialCouponsSchema,
  updateCouponSchema,
} from "@menucito/shared";
import type { AppEnv } from "../env";
import { requireMember, requirePermission } from "../middleware/require-member";
import { requirePlanFeature } from "../middleware/require-plan-feature";
import { requireSession } from "../middleware/require-session";
import { couponsServiceFor } from "../services/coupons";
import { domainErrorHandler, parseJsonBody, parseQuery } from "./http";

/** Discount coupons (spec 28a, Pro plan). */
export const couponsRoutes = new Hono<AppEnv>()
  .use("*", requireSession, requireMember, requirePlanFeature("coupons"))

  // Declared before /:id so literal segments are never read as a coupon id.
  .get("/options", requirePermission("coupons.edit"), async (c) => {
    return c.json(await couponsServiceFor(c.env.DB).options(c.get("member")));
  })

  .get("/customers", requirePermission("coupons.edit"), async (c) => {
    const query = parseQuery(c, couponCustomersQuerySchema);
    if ("response" in query) return query.response;
    return c.json(
      await couponsServiceFor(c.env.DB).searchCustomers(
        c.get("member"),
        query.data.q,
        query.data.restaurantIds,
      ),
    );
  })

  .get("/message", requirePermission("coupons.view"), async (c) => {
    return c.json(await couponsServiceFor(c.env.DB).getMessage(c.get("member")));
  })

  .put("/message", requirePermission("coupons.edit"), async (c) => {
    const body = await parseJsonBody(c, couponMessageSchema);
    if ("response" in body) return body.response;
    return c.json(await couponsServiceFor(c.env.DB).setMessage(c.get("member"), body.data));
  })

  .post("/special", requirePermission("coupons.edit"), async (c) => {
    const body = await parseJsonBody(c, specialCouponsSchema);
    if ("response" in body) return body.response;
    return c.json(await couponsServiceFor(c.env.DB).createSpecial(c.get("member"), body.data), 201);
  })

  .get("/", requirePermission("coupons.view"), async (c) => {
    const query = parseQuery(c, couponListQuerySchema);
    if ("response" in query) return query.response;
    return c.json(await couponsServiceFor(c.env.DB).list(c.get("member"), query.data));
  })

  .post("/", requirePermission("coupons.edit"), async (c) => {
    const body = await parseJsonBody(c, createCouponSchema);
    if ("response" in body) return body.response;
    return c.json(await couponsServiceFor(c.env.DB).create(c.get("member"), body.data), 201);
  })

  .get("/:id", requirePermission("coupons.view"), async (c) => {
    return c.json(await couponsServiceFor(c.env.DB).detail(c.get("member"), c.req.param("id")));
  })

  .get("/:id/orders", requirePermission("coupons.view"), async (c) => {
    const query = parseQuery(c, couponOrdersQuerySchema);
    if ("response" in query) return query.response;
    return c.json(
      await couponsServiceFor(c.env.DB).orders(c.get("member"), c.req.param("id"), query.data.page),
    );
  })

  .post("/:id/links", requirePermission("coupons.offer"), async (c) => {
    const body = await parseJsonBody(c, offerCouponSchema);
    if ("response" in body) return body.response;
    return c.json(await couponsServiceFor(c.env.DB).offerLinks(c.get("member"), c.req.param("id"), body.data));
  })

  .post("/:id/links/opened", requirePermission("coupons.offer"), async (c) => {
    const body = await parseJsonBody(c, markCouponOpenedSchema);
    if ("response" in body) return body.response;
    return c.json(await couponsServiceFor(c.env.DB).markOpened(c.get("member"), c.req.param("id"), body.data));
  })

  .patch("/:id", requirePermission("coupons.edit"), async (c) => {
    const body = await parseJsonBody(c, updateCouponSchema);
    if ("response" in body) return body.response;
    return c.json(await couponsServiceFor(c.env.DB).update(c.get("member"), c.req.param("id"), body.data));
  })

  .delete("/:id", requirePermission("coupons.edit"), async (c) => {
    await couponsServiceFor(c.env.DB).delete(c.get("member"), c.req.param("id"));
    return c.body(null, 204);
  })

  .onError(domainErrorHandler("coupons"));
