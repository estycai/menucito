/**
 * Mercado Pago Subscriptions client (change 21c): preapprovals without an associated plan and their
 * authorized payments. Amounts travel in pesos (Mercado Pago's unit); the rest of the app uses cents.
 * Tests replace it through `Env.MP_CLIENT`.
 */

export interface MpPreapproval {
  id: string;
  status: string;
  /** Our owner account id, sent when creating it. */
  externalReference: string | null;
  initPoint: string | null;
  /** Current amount of each charge, in cents. */
  amountCents: number | null;
}

export interface MpAuthorizedPayment {
  id: string;
  preapprovalId: string;
  /** `approved`, `rejected`, ... from the underlying payment; `null` while it was not attempted yet. */
  paymentStatus: string | null;
  amountCents: number;
  /** When the charge happened (or was scheduled). */
  date: Date;
}

export interface CreatePreapprovalInput {
  reason: string;
  externalReference: string;
  payerEmail: string;
  frequencyMonths: number;
  amountCents: number;
  backUrl: string;
}

/** A one-time payment (Checkout Pro), used for the difference of a plan upgrade (change 26). */
export interface MpPayment {
  id: string;
  /** `approved`, `rejected`, `pending`, `in_process`, ... */
  status: string;
  externalReference: string | null;
  amountCents: number;
  date: Date;
}

export interface CreatePreferenceInput {
  title: string;
  amountCents: number;
  externalReference: string;
  payerEmail: string;
  backUrl: string;
}

export interface MpPreference {
  id: string;
  initPoint: string;
}

export interface MercadoPagoClient {
  createPreapproval(input: CreatePreapprovalInput): Promise<MpPreapproval>;
  getPreapproval(id: string): Promise<MpPreapproval>;
  /** Cancels the preapproval: Mercado Pago stops charging. */
  cancelPreapproval(id: string): Promise<void>;
  /** Changes the amount of the next charges. */
  updatePreapprovalAmount(id: string, amountCents: number): Promise<void>;
  getAuthorizedPayment(id: string): Promise<MpAuthorizedPayment>;
  /** Checkout Pro preference for a single payment. */
  createPreference(input: CreatePreferenceInput): Promise<MpPreference>;
  getPayment(id: string): Promise<MpPayment>;
  /** Payments whose `external_reference` is `reference`, newest first. */
  searchPayments(reference: string): Promise<MpPayment[]>;
}

export class MercadoPagoError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const API = "https://api.mercadopago.com";
const toPesos = (cents: number) => Math.round(cents) / 100;
const toCents = (pesos: unknown) => (typeof pesos === "number" ? Math.round(pesos * 100) : null);
const str = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value) : null);

function readPreapproval(body: Record<string, unknown>): MpPreapproval {
  const recurring = (body.auto_recurring ?? {}) as Record<string, unknown>;
  return {
    id: str(body.id) ?? "",
    status: str(body.status) ?? "pending",
    externalReference: str(body.external_reference),
    initPoint: str(body.init_point),
    amountCents: toCents(recurring.transaction_amount),
  };
}

function readPayment(body: Record<string, unknown>): MpPayment {
  const date = str(body.date_approved) ?? str(body.date_created);
  return {
    id: str(body.id) ?? "",
    status: str(body.status) ?? "pending",
    externalReference: str(body.external_reference),
    amountCents: toCents(body.transaction_amount) ?? 0,
    date: date ? new Date(date) : new Date(),
  };
}

export function createMercadoPagoClient(accessToken: string, fetcher: typeof fetch = fetch): MercadoPagoClient {
  async function call(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    const res = await fetcher(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        ...(method === "POST" ? { "X-Idempotency-Key": crypto.randomUUID() } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new MercadoPagoError(res.status, `Mercado Pago ${method} ${path} answered ${res.status}: ${text.slice(0, 300)}`);
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }

  return {
    async createPreapproval(input) {
      const body = await call("POST", "/preapproval", {
        reason: input.reason,
        external_reference: input.externalReference,
        payer_email: input.payerEmail,
        auto_recurring: {
          frequency: input.frequencyMonths,
          frequency_type: "months",
          transaction_amount: toPesos(input.amountCents),
          currency_id: "ARS",
        },
        back_url: input.backUrl,
        status: "pending",
      });
      return readPreapproval(body);
    },

    async getPreapproval(id) {
      return readPreapproval(await call("GET", `/preapproval/${encodeURIComponent(id)}`));
    },

    async cancelPreapproval(id) {
      await call("PUT", `/preapproval/${encodeURIComponent(id)}`, { status: "cancelled" });
    },

    async updatePreapprovalAmount(id, amountCents) {
      await call("PUT", `/preapproval/${encodeURIComponent(id)}`, {
        auto_recurring: { transaction_amount: toPesos(amountCents), currency_id: "ARS" },
      });
    },

    async createPreference(input) {
      const body = await call("POST", "/checkout/preferences", {
        items: [{ title: input.title, quantity: 1, unit_price: toPesos(input.amountCents), currency_id: "ARS" }],
        payer: { email: input.payerEmail },
        external_reference: input.externalReference,
        back_urls: { success: input.backUrl, failure: input.backUrl, pending: input.backUrl },
        auto_return: "approved",
      });
      return { id: str(body.id) ?? "", initPoint: str(body.init_point) ?? "" };
    },

    async getPayment(id) {
      return readPayment(await call("GET", `/v1/payments/${encodeURIComponent(id)}`));
    },

    async searchPayments(reference) {
      const body = await call(
        "GET",
        `/v1/payments/search?sort=date_created&criteria=desc&external_reference=${encodeURIComponent(reference)}`,
      );
      const results = Array.isArray(body.results) ? (body.results as Record<string, unknown>[]) : [];
      return results.map(readPayment);
    },

    async getAuthorizedPayment(id) {
      const body = await call("GET", `/authorized_payments/${encodeURIComponent(id)}`);
      const payment = (body.payment ?? {}) as Record<string, unknown>;
      const date = str(body.debit_date) ?? str(body.date_created) ?? str(body.last_modified);
      return {
        id: str(body.id) ?? id,
        preapprovalId: str(body.preapproval_id) ?? "",
        paymentStatus: str(payment.status),
        amountCents: toCents(body.transaction_amount) ?? 0,
        date: date ? new Date(date) : new Date(),
      };
    },
  };
}

/**
 * Validates Mercado Pago's `x-signature` (`ts=...,v1=...`): HMAC-SHA256 with the webhook secret over
 * `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`. `data.id` comes from the query string and is lowercased
 * when alphanumeric, as Mercado Pago signs it. Notifications older than `maxAgeMs` are refused (replays).
 */
export async function validMercadoPagoSignature(
  input: { signature: string | undefined; requestId: string | undefined; dataId: string | undefined },
  secret: string,
  now: Date = new Date(),
  maxAgeMs = 10 * 60 * 1000,
): Promise<boolean> {
  if (!input.signature || !input.dataId) return false;
  const parts = Object.fromEntries(
    input.signature.split(",").map((part) => {
      const [key = "", ...rest] = part.split("=");
      return [key.trim(), rest.join("=").trim()];
    }),
  );
  const ts = parts.ts;
  const v1 = parts.v1;
  if (!ts || !v1) return false;
  // `ts` is in milliseconds in current notifications; accept seconds too.
  const tsMs = ts.length <= 10 ? Number(ts) * 1000 : Number(ts);
  if (!Number.isFinite(tsMs) || Math.abs(now.getTime() - tsMs) > maxAgeMs) return false;

  const dataId = /^[a-z0-9]+$/i.test(input.dataId) ? input.dataId.toLowerCase() : input.dataId;
  let manifest = `id:${dataId};`;
  if (input.requestId) manifest += `request-id:${input.requestId};`;
  manifest += `ts:${ts};`;

  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(manifest)));
  const expected = [...mac].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (expected.length !== v1.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ v1.charCodeAt(i);
  return diff === 0;
}

/** Signs a notification like Mercado Pago does (tests and local tooling). */
export async function signMercadoPagoNotification(secret: string, dataId: string, requestId: string, ts: string): Promise<string> {
  const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(manifest)));
  return `ts=${ts},v1=${[...mac].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
