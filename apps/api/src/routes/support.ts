import { Hono } from "hono";
import { createAuth } from "../auth";
import type { AppEnv } from "../env";

/**
 * Public support handoff endpoint (`GET /api/support/enter?token=<token>`, spec 27).
 * Delegates to the Better Auth `support-enter` plugin so session cookies are signed identically
 * to normal sessions without exposing `/api/auth/support/enter` as the public contract.
 */
export const supportRoutes = new Hono<AppEnv>().get("/enter", async (c) => {
  const url = new URL(c.req.url);
  url.pathname = "/api/auth/support/enter";
  const forwarded = new Request(url.toString(), {
    method: "GET",
    headers: c.req.raw.headers,
  });
  return createAuth(c.env).handler(forwarded);
});
