import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { BillingSummary, MyRestaurant } from "@menucito/shared";
import app from "../src/index";
import type { Env } from "../src/env";
import { signMercadoPagoNotification, type MercadoPagoClient, type MpAuthorizedPayment, type MpPreapproval } from "../src/mercadopago";
import { billingServiceFor } from "../src/services/billing";
import { captureEmails, ownerWithRestaurant, type OwnerFixture } from "./helpers";

const SECRET = "webhook-secret";

/** In-memory Mercado Pago: preapprovals and authorized payments the tests drive by hand. */
function fakeMercadoPago() {
  const preapprovals = new Map<string, MpPreapproval & { frequencyMonths: number; payerEmail: string }>();
  const payments = new Map<string, MpAuthorizedPayment>();
  const cancelled: string[] = [];
  const prefix = crypto.randomUUID().slice(0, 8);
  let sequence = 0;
  const client: MercadoPagoClient = {
    async createPreapproval(input) {
      const id = `pre-${prefix}-${++sequence}`;
      const row = {
        id,
        status: "pending",
        externalReference: input.externalReference,
        initPoint: `https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_id=${id}`,
        amountCents: input.amountCents,
        frequencyMonths: input.frequencyMonths,
        payerEmail: input.payerEmail,
      };
      preapprovals.set(id, row);
      return row;
    },
    async getPreapproval(id) {
      const row = preapprovals.get(id);
      if (!row) throw new Error("not found");
      return row;
    },
    async cancelPreapproval(id) {
      cancelled.push(id);
      const row = preapprovals.get(id);
      if (row) row.status = "cancelled";
    },
    async updatePreapprovalAmount(id, amountCents) {
      const row = preapprovals.get(id);
      if (row) row.amountCents = amountCents;
    },
    async getAuthorizedPayment(id) {
      const row = payments.get(id);
      if (!row) throw new Error("not found");
      return row;
    },
  };
  return { client, preapprovals, payments, cancelled, idOf: (n: number) => `pre-${prefix}-${n}` };
}

type Fake = ReturnType<typeof fakeMercadoPago>;
const bindingsFor = (fake: Fake): Partial<Env> => ({ MP_CLIENT: fake.client, MP_WEBHOOK_SECRET: SECRET });

async function ownerWithMp(plan: "free" | "pro" = "free") {
  const fake = fakeMercadoPago();
  const owner = await ownerWithRestaurant({ plan, bindings: bindingsFor(fake) });
  return { owner, fake };
}

async function notify(fake: Fake, type: string, dataId: string, options: { secret?: string } = {}) {
  const ts = String(Date.now());
  const requestId = crypto.randomUUID();
  const signature = await signMercadoPagoNotification(options.secret ?? SECRET, dataId, requestId, ts);
  return app.request(
    `/api/webhooks/mercadopago?data.id=${dataId}&type=${type}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-signature": signature, "x-request-id": requestId },
      body: JSON.stringify({ type, action: "updated", data: { id: dataId } }),
    },
    { ...env, ...bindingsFor(fake) },
  );
}

async function accountIdOf(owner: OwnerFixture): Promise<string> {
  const row = await env.DB.prepare("SELECT account_id FROM restaurants WHERE id = ?").bind(owner.restaurantId).first<{ account_id: string }>();
  return row!.account_id;
}

async function summary(owner: OwnerFixture): Promise<BillingSummary> {
  return (await (await owner.client.get("/api/billing")).json()) as BillingSummary;
}

async function plan(owner: OwnerFixture): Promise<string> {
  return ((await (await owner.client.get("/api/restaurants/me")).json()) as MyRestaurant).account.plan;
}

/** Checkout, authorization and a first approved charge: the account ends up subscribed. */
async function subscribe(owner: OwnerFixture, fake: Fake, body: { plan: "basic" | "pro"; cycle: "monthly" | "annual" }) {
  const res = await owner.client.post("/api/billing/checkout", body);
  expect(res.status).toBe(201);
  const preapprovalId = [...fake.preapprovals.keys()].at(-1)!;
  fake.preapprovals.get(preapprovalId)!.status = "authorized";
  expect((await notify(fake, "subscription_preapproval", preapprovalId)).status).toBe(200);
  const paymentId = `pay-${preapprovalId}-1`;
  fake.payments.set(paymentId, {
    id: paymentId,
    preapprovalId,
    paymentStatus: "approved",
    amountCents: fake.preapprovals.get(preapprovalId)!.amountCents!,
    date: new Date(),
  });
  expect((await notify(fake, "subscription_authorized_payment", paymentId)).status).toBe(200);
  return { preapprovalId, paymentId };
}

describe("billing (21c)", () => {
  it("answers 503 at checkout without Mercado Pago credentials", async () => {
    const owner = await ownerWithRestaurant({ plan: "free" });
    const res = await owner.client.post("/api/billing/checkout", { plan: "pro", cycle: "monthly" });
    expect(res.status).toBe(503);
    expect((await summary(owner)).available).toBe(false);
  });

  it("creates a preapproval with the plan price and returns its checkout URL", async () => {
    const { owner, fake } = await ownerWithMp();
    const res = await owner.client.post("/api/billing/checkout", { plan: "pro", cycle: "annual" });
    expect(res.status).toBe(201);
    const { initPoint } = (await res.json()) as { initPoint: string };
    expect(initPoint).toContain(`preapproval_id=${fake.idOf(1)}`);
    const created = fake.preapprovals.get(fake.idOf(1))!;
    expect(created.amountCents).toBe(800_000 * 12);
    expect(created.frequencyMonths).toBe(12);
    expect(created.payerEmail).toBe(owner.email);
    // Nothing changes until Mercado Pago charges.
    expect(await plan(owner)).toBe("free");
    expect((await summary(owner)).subscription).toMatchObject({ plan: "pro", cycle: "annual", status: "pending", paidUntil: null });
  });

  it("upgrades the plan on the first approved charge, once even if the notification repeats", async () => {
    const { owner, fake } = await ownerWithMp();
    const { paymentId } = await subscribe(owner, fake, { plan: "basic", cycle: "monthly" });
    expect(await plan(owner)).toBe("basic");
    const first = await summary(owner);
    expect(first.subscription).toMatchObject({ status: "authorized", amountCents: 599_000 });
    expect(first.payments).toHaveLength(1);

    expect((await notify(fake, "subscription_authorized_payment", paymentId)).status).toBe(200);
    const again = await summary(owner);
    expect(again.payments).toHaveLength(1);
    expect(again.subscription?.paidUntil).toBe(first.subscription?.paidUntil);
  });

  it("refuses a second checkout while subscribed and replaces an abandoned one", async () => {
    const { owner, fake } = await ownerWithMp();
    await owner.client.post("/api/billing/checkout", { plan: "basic", cycle: "monthly" });
    await owner.client.post("/api/billing/checkout", { plan: "pro", cycle: "monthly" });
    expect(fake.cancelled).toEqual([fake.idOf(1)]);
    expect((await summary(owner)).subscription?.plan).toBe("pro");

    fake.preapprovals.get(fake.idOf(2))!.status = "authorized";
    await notify(fake, "subscription_preapproval", fake.idOf(2));
    const res = await owner.client.post("/api/billing/checkout", { plan: "basic", cycle: "annual" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("SUBSCRIPTION_ACTIVE");
  });

  it("refuses unsigned or badly signed notifications", async () => {
    const { fake } = await ownerWithMp();
    expect((await notify(fake, "subscription_preapproval", "pre1", { secret: "other" })).status).toBe(401);
    const unsigned = await app.request(
      "/api/webhooks/mercadopago?data.id=pre1&type=subscription_preapproval",
      { method: "POST", body: "{}" },
      { ...env, ...bindingsFor(fake) },
    );
    expect(unsigned.status).toBe(401);
  });

  it("keeps the plan after a rejected charge and emails the owner", async () => {
    const { owner, fake } = await ownerWithMp();
    const { preapprovalId } = await subscribe(owner, fake, { plan: "pro", cycle: "monthly" });
    fake.payments.set("rejected-1", { id: "rejected-1", preapprovalId, paymentStatus: "rejected", amountCents: 999_000, date: new Date() });
    const mail = captureEmails();
    try {
      await notify(fake, "subscription_authorized_payment", "rejected-1");
      expect(mail.emails.map((email) => email.subject)).toEqual(["No pudimos cobrar tu plan"]);
    } finally {
      mail.restore();
    }
    expect(await plan(owner)).toBe("pro");
    expect((await summary(owner)).subscription?.lastPaymentRejected).toBe(true);
  });

  it("cancels the renewal but keeps the plan until the paid period ends", async () => {
    const { owner, fake } = await ownerWithMp();
    const { preapprovalId } = await subscribe(owner, fake, { plan: "pro", cycle: "monthly" });
    const res = await owner.client.post("/api/billing/cancel", {});
    expect(res.status).toBe(200);
    expect(fake.cancelled).toContain(preapprovalId);
    expect(((await res.json()) as BillingSummary).subscription).toMatchObject({ status: "cancelled", cancelRequested: true });
    expect(await plan(owner)).toBe("pro");
    expect((await owner.client.post("/api/billing/cancel", {})).status).toBe(404);
  });

  it("daily job: warns before a cancelled plan ends and drops expired ones to free", async () => {
    const { owner, fake } = await ownerWithMp();
    await subscribe(owner, fake, { plan: "pro", cycle: "monthly" });
    await owner.client.post("/api/billing/cancel", {});
    const accountId = await accountIdOf(owner);
    const service = billingServiceFor({ ...env, MP_CLIENT: fake.client } as Env);
    const setPaidUntil = (ms: number) =>
      env.DB.prepare("UPDATE subscriptions SET paid_until = ? WHERE account_id = ?").bind(ms, accountId).run();

    const mail = captureEmails();
    try {
      await setPaidUntil(Date.now() + 2 * 24 * 60 * 60 * 1000);
      await service.runDaily();
      await service.runDaily();
      expect(mail.emails.filter((email) => email.to === owner.email).map((email) => email.subject)).toEqual(["Tu plan está por vencer"]);
      expect(await plan(owner)).toBe("pro");

      await setPaidUntil(Date.now() - 1000);
      await service.runDaily();
      expect(await plan(owner)).toBe("free");
      expect(mail.emails.filter((email) => email.to === owner.email).map((email) => email.subject)).toContain("Tu plan venció");
    } finally {
      mail.restore();
    }
  });

  it("daily job: an authorized subscription keeps the grace days, then is cancelled and dropped", async () => {
    const { owner, fake } = await ownerWithMp();
    const { preapprovalId } = await subscribe(owner, fake, { plan: "basic", cycle: "monthly" });
    const accountId = await accountIdOf(owner);
    const service = billingServiceFor({ ...env, MP_CLIENT: fake.client } as Env);
    const day = 24 * 60 * 60 * 1000;
    const setPaidUntil = (ms: number) =>
      env.DB.prepare("UPDATE subscriptions SET paid_until = ? WHERE account_id = ?").bind(ms, accountId).run();

    await setPaidUntil(Date.now() - 3 * day);
    await service.runDaily();
    expect(await plan(owner)).toBe("basic");

    await setPaidUntil(Date.now() - 6 * day);
    await service.runDaily();
    expect(await plan(owner)).toBe("free");
    expect(fake.cancelled).toContain(preapprovalId);
  });

  it("never expires a gifted account without a subscription", async () => {
    const owner = await ownerWithRestaurant({ plan: "pro" });
    await billingServiceFor({ ...env } as Env).runDaily();
    expect(await plan(owner)).toBe("pro");
  });

  it("adds an extra Pro locale to the subscription charge", async () => {
    const { owner, fake } = await ownerWithMp();
    const { preapprovalId } = await subscribe(owner, fake, { plan: "pro", cycle: "monthly" });
    const included = ((await (await owner.client.get("/api/restaurants/me")).json()) as MyRestaurant).account.maxLocales ?? 0;
    for (let i = 1; i < included; i++) {
      const res = await owner.client.post("/api/restaurants", { name: `Local ${i}`, slug: `extra-${crypto.randomUUID().slice(0, 8)}`, whatsapp: "11 1234-5678" });
      expect(res.status).toBe(201);
    }
    const extra = await owner.client.post("/api/restaurants", {
      name: "Local extra",
      slug: `extra-${crypto.randomUUID().slice(0, 8)}`,
      whatsapp: "11 1234-5678",
      addExtraLocale: true,
    });
    expect(extra.status).toBe(201);
    expect(fake.preapprovals.get(preapprovalId)!.amountCents).toBe(999_000 + 499_000);
    expect((await summary(owner)).subscription?.amountCents).toBe(999_000 + 499_000);
  });
});
