import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vitest";
import type {
  ApiErrorBody,
  MyRestaurant,
  SuperadminAccountDetail,
  SuperadminAccountList,
  SuperadminAuditList,
  SuperadminSupportSession,
} from "@menucito/shared";
import { ownerAccounts, restaurantMembers, subscriptions, supportSessions } from "../src/db/schema";
import type { Env } from "../src/env";
import type { MercadoPagoClient } from "../src/mercadopago";
import { billingServiceFor } from "../src/services/billing";
import { SUPPORT_AUDIT_ROUTES } from "../src/services/support-audit";
import { Client, ownerWithRestaurant } from "./helpers";
import { OWNER_ROUTES } from "./route-permissions";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function generateRs256KeyPair(kid = "test-kid-1") {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey & { kid?: string };
  publicJwk.kid = kid;
  return { privateKey: pair.privateKey, publicJwk, kid };
}

async function signJwt(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<string> {
  const enc = new TextEncoder();
  const h = toBase64Url(enc.encode(JSON.stringify(header)));
  const p = toBase64Url(enc.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, privateKey, enc.encode(`${h}.${p}`)));
  return `${h}.${p}.${toBase64Url(sig)}`;
}

describe("requireSuperadmin guard (spec 27)", () => {
  it("ignores SUPERADMIN_DEV_EMAIL outside a local auth origin", async () => {
    const remote = new Client({ SUPERADMIN_DEV_EMAIL: "op@salecomanda.com", BETTER_AUTH_URL: "https://app.salecomanda.com" });
    expect((await remote.request("/api/superadmin/accounts")).status).toBe(404);
    const local = new Client({ SUPERADMIN_DEV_EMAIL: "op@salecomanda.com" });
    expect((await local.request("/api/superadmin/accounts")).status).toBe(200);
  });

  it("returns 404 when Cf-Access-Jwt-Assertion is missing", async () => {
    const client = new Client({
      ACCESS_AUD: "aud-prod",
      SUPERADMIN_EMAILS: "op@salecomanda.com",
      ACCESS_JWKS: [],
    });
    const res = await client.get("/api/superadmin/accounts");
    expect(res.status).toBe(404);
    expect(((await res.json()) as ApiErrorBody).error.code).toBe("NOT_FOUND");
  });

  it("rejects invalid signature, wrong aud, expired exp, and unlisted email with 404; accepts valid JWT", async () => {
    const good = await generateRs256KeyPair("kid-1");
    const other = await generateRs256KeyPair("kid-1");
    const bindings: Partial<Env> = {
      ACCESS_AUD: "aud-prod",
      SUPERADMIN_EMAILS: "op@salecomanda.com,other@salecomanda.com",
      ACCESS_JWKS: [good.publicJwk],
    };
    const nowSec = Math.floor(Date.now() / 1000);

    // 1. Invalid signature (signed with another key)
    const badSig = await signJwt(
      other.privateKey,
      { alg: "RS256", kid: "kid-1" },
      { aud: ["aud-prod"], email: "op@salecomanda.com", exp: nowSec + 300 },
    );
    expect(
      (await new Client(bindings).request("/api/superadmin/accounts", { headers: { "Cf-Access-Jwt-Assertion": badSig } })).status,
    ).toBe(404);

    // 2. Wrong aud
    const badAud = await signJwt(
      good.privateKey,
      { alg: "RS256", kid: "kid-1" },
      { aud: ["wrong-aud"], email: "op@salecomanda.com", exp: nowSec + 300 },
    );
    expect(
      (await new Client(bindings).request("/api/superadmin/accounts", { headers: { "Cf-Access-Jwt-Assertion": badAud } })).status,
    ).toBe(404);

    // 3. Expired
    const expired = await signJwt(
      good.privateKey,
      { alg: "RS256", kid: "kid-1" },
      { aud: ["aud-prod"], email: "op@salecomanda.com", exp: nowSec - 10 },
    );
    expect(
      (await new Client(bindings).request("/api/superadmin/accounts", { headers: { "Cf-Access-Jwt-Assertion": expired } })).status,
    ).toBe(404);

    // 4. Email not in allowlist
    const unlisted = await signJwt(
      good.privateKey,
      { alg: "RS256", kid: "kid-1" },
      { aud: ["aud-prod"], email: "stranger@example.com", exp: nowSec + 300 },
    );
    expect(
      (await new Client(bindings).request("/api/superadmin/accounts", { headers: { "Cf-Access-Jwt-Assertion": unlisted } })).status,
    ).toBe(404);

    // 5. Valid JWT (case-insensitive email)
    const valid = await signJwt(
      good.privateKey,
      { alg: "RS256", kid: "kid-1" },
      { aud: ["aud-prod"], email: "OP@SaleComanda.com", exp: nowSec + 300 },
    );
    const okRes = await new Client(bindings).request("/api/superadmin/accounts", {
      headers: { "Cf-Access-Jwt-Assertion": valid },
    });
    expect(okRes.status).toBe(200);
  });
});

describe("support audit label coverage (spec 27)", () => {
  it("declares an audit label for every non-GET owner route", () => {
    const writeRoutes = OWNER_ROUTES.filter((r) => r.method !== "GET");
    const missing = writeRoutes
      .map((r) => `${r.method} ${r.pattern}`)
      .filter((key) => !(key in SUPPORT_AUDIT_ROUTES));
    expect(missing).toEqual([]);
  });
});

describe("support mode handoff, permissions, invisibility and audit (spec 27)", () => {
  const opsClient = () => new Client({ SUPERADMIN_DEV_EMAIL: "esteban@salecomanda.com" });

  it("handles full support lifecycle: handoff, single-use token, permissions, audit with details, and revoke", async () => {
    const { client: owner, restaurantId } = await ownerWithRestaurant({ plan: "pro" });

    // Owner creates a category and a product
    const catRes = await owner.post("/api/categories", { name: "Pizzas" });
    expect(catRes.status).toBe(201);
    const category = (await catRes.json()) as { id: string };
    const prodRes = await owner.post("/api/products", {
      categoryId: category.id,
      name: "Muzzarella",
      priceCents: 1_500_000,
    });
    expect(prodRes.status).toBe(201);
    const product = (await prodRes.json()) as { id: string };

    // Operator creates a support grant
    const ops = opsClient();
    const grantRes = await ops.post("/api/superadmin/support-sessions", { restaurantId });
    expect(grantRes.status).toBe(201);
    const { id: supportSessionId, enterUrl } = (await grantRes.json()) as { id: string; enterUrl: string };
    expect(enterUrl).toContain("/api/support/enter?token=");

    // Handoff creates a 2h session cookie and redirects to /?supportRestaurantId=...
    const support = new Client();
    const enterRes = await support.open(enterUrl);
    expect(enterRes.status).toBe(302);
    expect(enterRes.headers.get("Location")).toBe(`/?supportRestaurantId=${encodeURIComponent(restaurantId)}`);
    expect(support.hasSession).toBe(true);

    // Reusing the same token fails cleanly with redirect to supportError=expired
    const reuseRes = await new Client().open(enterUrl);
    expect(reuseRes.status).toBe(302);
    expect(reuseRes.headers.get("Location")).toBe("/?supportError=expired");

    // Invalid token also redirects cleanly
    const badRes = await new Client().get("/api/support/enter?token=nonexistent");
    expect(badRes.status).toBe(302);
    expect(badRes.headers.get("Location")).toBe("/?supportError=expired");

    // GET /api/restaurants/me exposes support info only for support session (not for owner)
    const supportMe = (await (await support.get("/api/restaurants/me")).json()) as MyRestaurant;
    expect(supportMe.support).not.toBeNull();
    expect(supportMe.support!.restaurantName).toBe("Lo de Marta");
    expect(supportMe.planExpiry).toBeNull();

    const ownerMe = (await (await owner.get("/api/restaurants/me")).json()) as MyRestaurant;
    expect(ownerMe.support).toBeNull();

    // Support member is completely invisible in GET /api/members
    const ownerMembers = (await (await owner.get("/api/members")).json()) as { members: { id: string; isOwner: boolean }[]; total: number };
    expect(ownerMembers.total).toBe(1);
    const ownerMemberId = ownerMembers.members[0]!.id;

    // Support can edit menu (product price + availability) and store settings
    const patchProd = await support.patch(`/api/products/${product.id}`, {
      priceCents: 1_800_000,
      available: false,
    });
    expect(patchProd.status).toBe(200);

    const patchSettings = await support.patch("/api/restaurants/me/settings", { acceptingOrders: false });
    expect(patchSettings.status).toBe(200);

    // Support can view orders/customers/cash, but writes return 403
    expect((await support.get("/api/orders")).status).toBe(200);
    expect((await support.post("/api/orders", {})).status).toBe(403);
    expect((await support.post("/api/cash-sessions", { openingCashCents: 0 })).status).toBe(403);
    expect((await support.post("/api/customer-tags", { name: "VIP" })).status).toBe(403);

    // Support gets 403 SUPPORT_FORBIDDEN on billing & plan routes
    const billingRes = await support.get("/api/billing");
    expect(billingRes.status).toBe(403);
    expect(((await billingRes.json()) as ApiErrorBody).error.code).toBe("SUPPORT_FORBIDDEN");

    const planRes = await support.put("/api/restaurants/me/plan", { plan: "pro" });
    expect(planRes.status).toBe(403);
    expect(((await planRes.json()) as ApiErrorBody).error.code).toBe("SUPPORT_FORBIDDEN");

    // Support gets 403 SUPPORT_FORBIDDEN on owner credentials / deactivation / deletion and on itself
    const ownerPassRes = await support.put(`/api/members/${ownerMemberId}/password`, { password: "newpassword123" });
    expect(ownerPassRes.status).toBe(403);
    expect(((await ownerPassRes.json()) as ApiErrorBody).error.code).toBe("SUPPORT_FORBIDDEN");

    const ownerDeactRes = await support.patch(`/api/members/${ownerMemberId}/active`, { active: false });
    expect(ownerDeactRes.status).toBe(403);
    expect(((await ownerDeactRes.json()) as ApiErrorBody).error.code).toBe("SUPPORT_FORBIDDEN");

    const db = drizzle(env.DB);
    const supportRow = await db.select().from(restaurantMembers).where(eq(restaurantMembers.isSupport, true)).get();
    expect(supportRow).toBeDefined();
    const selfRes = await support.delete(`/api/members/${supportRow!.id}`);
    expect(selfRes.status).toBe(403);
    expect(((await selfRes.json()) as ApiErrorBody).error.code).toBe("SUPPORT_FORBIDDEN");

    // Active sessions list includes this session
    const activeRes = await ops.get("/api/superadmin/support-sessions");
    expect(activeRes.status).toBe(200);
    const { sessions } = (await activeRes.json()) as { sessions: SuperadminSupportSession[] };
    expect(sessions.some((s) => s.id === supportSessionId)).toBe(true);

    // Audit recorded both panel and support actions, including errors and product price/availability detail
    const auditRes = await ops.get(`/api/superadmin/audit?accountId=${encodeURIComponent(supportRow!.accountId)}`);
    expect(auditRes.status).toBe(200);
    const audit = (await auditRes.json()) as SuperadminAuditList;
    const prodAudit = audit.entries.find((e) => e.action === "product.update");
    expect(prodAudit).toBeDefined();
    expect(prodAudit!.origin).toBe("support");
    expect(prodAudit!.result).toBe("ok");
    expect(prodAudit!.label).toContain("Muzzarella");
    expect(prodAudit!.detail).toContain("15.000");
    expect(prodAudit!.detail).toContain("18.000");
    expect(prodAudit!.detail).toContain("agotado sí");

    const failedOrderAudit = audit.entries.find((e) => e.action === "order.create");
    expect(failedOrderAudit).toBeDefined();
    expect(failedOrderAudit!.result).toBe("error");
    expect(failedOrderAudit!.status).toBe(403);

    // Revoking support session immediately invalidates subsequent requests
    const delRes = await ops.delete(`/api/superadmin/support-sessions/${supportSessionId}`);
    expect(delRes.status).toBe(204);
    const afterRevoke = await support.get("/api/restaurants/me");
    expect(afterRevoke.status).toBe(401);
  });

  it("rejects an expired grant token cleanly", async () => {
    const { restaurantId } = await ownerWithRestaurant({ plan: "free" });
    const ops = opsClient();
    const { id, enterUrl } = (await (
      await ops.post("/api/superadmin/support-sessions", { restaurantId })
    ).json()) as { id: string; enterUrl: string };

    // Force grant_expires_at into the past
    const db = drizzle(env.DB);
    await db
      .update(supportSessions)
      .set({ grantExpiresAt: new Date(Date.now() - 5_000) })
      .where(eq(supportSessions.id, id));

    const res = await new Client().open(enterUrl);
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/?supportError=expired");
  });
});

describe("manual plans, inverse MP block, expiry cron, and planExpiry in /me (spec 27)", () => {
  const opsClient = () => new Client({ SUPERADMIN_DEV_EMAIL: "esteban@salecomanda.com" });

  it("records manual payment, stacks renewals, blocks extraLocales on basic, blocks MP checkout, and expires via runDaily", async () => {
    const { client: owner, restaurantId, slug } = await ownerWithRestaurant({ plan: "free" });

    const ops = opsClient();
    const listRes = await ops.get(`/api/superadmin/accounts?q=${encodeURIComponent(slug)}`);
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as SuperadminAccountList;
    expect(list.accounts).toHaveLength(1);
    const accountId = list.accounts[0]!.id;

    // Extra locales on basic -> 400
    const badExtra = await ops.post(`/api/superadmin/accounts/${accountId}/manual-payments`, {
      plan: "basic",
      extraLocales: 1,
      period: { kind: "month" },
      method: "cash",
    });
    expect(badExtra.status).toBe(400);

    // Record Pro + 1 extra for 1 month
    const firstPay = await ops.post(`/api/superadmin/accounts/${accountId}/manual-payments`, {
      plan: "pro",
      extraLocales: 1,
      period: { kind: "month" },
      method: "transfer",
      amountCents: 1_498_000,
      note: "Transferencia banco",
    });
    expect(firstPay.status).toBe(201);
    const firstRecord = (await firstPay.json()) as { paidUntil: string };

    // Detail reflects Pro + 1 extra + manual payment history
    const detail = (await (await ops.get(`/api/superadmin/accounts/${accountId}`)).json()) as SuperadminAccountDetail;
    expect(detail.plan).toBe("pro");
    expect(detail.extraLocales).toBe(1);
    expect(detail.billingSource).toBe("manual");
    expect(detail.manualPayments).toHaveLength(1);

    // Second payment stacks onto the existing paidUntil
    const secondPay = await ops.post(`/api/superadmin/accounts/${accountId}/manual-payments`, {
      plan: "pro",
      extraLocales: 1,
      period: { kind: "month" },
      method: "cash",
    });
    expect(secondPay.status).toBe(201);
    const secondRecord = (await secondPay.json()) as { periodStart: string; paidUntil: string };
    expect(secondRecord.periodStart).toBe(firstRecord.paidUntil);
    expect(new Date(secondRecord.paidUntil).getTime()).toBeGreaterThan(new Date(firstRecord.paidUntil).getTime());

    // Inverse block: owner cannot start MP checkout while manual plan is active -> 409 MANUAL_PLAN_ACTIVE
    const fakeMp = {} as unknown as MercadoPagoClient;
    const ownerWithMp = new Client({ MP_CLIENT: fakeMp });
    // Copy session cookies by calling with owner? Instead test through billingServiceFor directly or copy cookie:
    const mpCheckoutRes = await owner.request("/api/billing/checkout", {
      method: "POST",
      body: JSON.stringify({ plan: "pro", cycle: "monthly" }),
    });
    // Without MP_CLIENT it's 503, so let's verify via billingServiceFor with fakeMp:
    expect(mpCheckoutRes.status).toBe(503);
    void ownerWithMp;
    await expect(
      billingServiceFor({ ...(env as unknown as Env), MP_CLIENT: fakeMp }).checkout(accountId, {
        plan: "pro",
        cycle: "monthly",
      }),
    ).rejects.toMatchObject({ code: "MANUAL_PLAN_ACTIVE" });

    // Owner creates a second locale while on Pro
    const secondLocaleRes = await owner.post("/api/restaurants", {
      name: "Bar Manual Sucursal 2",
      slug: `${slug}-2`,
      whatsapp: "11 5555-6666",
    });
    expect(secondLocaleRes.status).toBe(201);

    // Force manual_paid_until to 3 days from now -> GET /api/restaurants/me returns planExpiry
    const db = drizzle(env.DB);
    const inThreeDays = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    await db
      .update(ownerAccounts)
      .set({ manualPaidUntil: inThreeDays })
      .where(eq(ownerAccounts.id, accountId));

    const meSoon = (await (await owner.get("/api/restaurants/me")).json()) as MyRestaurant;
    expect(meSoon.planExpiry).toEqual({ paidUntil: inThreeDays.toISOString(), source: "manual" });

    // Force manual_paid_until into the past -> runDaily downgrades to free, resets extraLocales, pauses 2nd locale
    await db
      .update(ownerAccounts)
      .set({ manualPaidUntil: new Date(Date.now() - 60_000) })
      .where(eq(ownerAccounts.id, accountId));

    const daily = await billingServiceFor(env as unknown as Env).runDaily();
    expect(daily.expired).toBeGreaterThanOrEqual(1);

    const afterExpiry = (await (await owner.get("/api/restaurants/me")).json()) as MyRestaurant;
    expect(afterExpiry.account.plan).toBe("free");
    expect(afterExpiry.account.extraLocales).toBe(0);
    expect(afterExpiry.planExpiry).toBeNull();
    expect(afterExpiry.locales.find((l) => l.id === restaurantId)?.paused).toBe(false);
    expect(afterExpiry.locales.find((l) => l.id !== restaurantId)?.paused).toBe(true);
  });

  it("returns 409 MP_SUBSCRIPTION_ACTIVE when trying to mark an account with an open MP subscription as paid", async () => {
    const { slug } = await ownerWithRestaurant({ plan: "free" });
    const ops = opsClient();
    const list = (await (await ops.get(`/api/superadmin/accounts?q=${encodeURIComponent(slug)}`)).json()) as SuperadminAccountList;
    const accountId = list.accounts[0]!.id;

    const db = drizzle(env.DB);
    const at = new Date();
    await db.insert(subscriptions).values({
      id: crypto.randomUUID(),
      accountId,
      mpPreapprovalId: `pre-${crypto.randomUUID()}`,
      plan: "pro",
      cycle: "monthly",
      amountCents: 999_000,
      status: "authorized",
      paidUntil: new Date(at.getTime() + 15 * 24 * 60 * 60 * 1000),
      createdAt: at,
      updatedAt: at,
    });

    const res = await ops.post(`/api/superadmin/accounts/${accountId}/manual-payments`, {
      plan: "pro",
      extraLocales: 0,
      period: { kind: "month" },
      method: "cash",
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as ApiErrorBody).error.code).toBe("MP_SUBSCRIPTION_ACTIVE");
  });
});
