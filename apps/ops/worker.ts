interface OpsWorkerEnv {
  API: Fetcher;
}

/**
 * Cloudflare Worker for the operations panel (`ops.salecomanda.com` / `ops-staging.salecomanda.com`, spec 27).
 * Only forwards `/api/superadmin/*` to the API Worker via service binding (preserving all headers,
 * including `Cf-Access-Jwt-Assertion`). Any other `/api/*` request answers 404.
 */
export default {
  async fetch(request: Request, env: OpsWorkerEnv): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/superadmin" || pathname.startsWith("/api/superadmin/")) {
      return env.API.fetch(request);
    }
    return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Not found" } }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  },
};
