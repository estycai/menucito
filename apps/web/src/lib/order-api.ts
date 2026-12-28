import type {
  ApiErrorBody,
  CartLine,
  CouponRejectReason,
  CouponValidationResponse,
  CreateOrderRequestInput,
  CreateOrderResponse,
  OrderDelivery,
  PaymentMethod,
  PriceChangeDetail,
  PublicMenu,
  PublicMenuPaused,
  ValidateCouponRequestInput,
} from "@menucito/shared";
import type { OrderFormValues } from "./order-form";
import { pesosInputCents } from "./order-form";

/** How long the order request (headers and body) may take before it counts as a network error. */
export const ORDER_SUBMIT_TIMEOUT_MS = 15000;

/**
 * The request body for a validated form (see `getFormErrors`). Text is trimmed and takeaway orders
 * never carry an address, even when the diner typed one before switching. A geocoded `delivery`
 * address (stores in `zones` mode) replaces the typed one. `tipCents` is the amount already rounded
 * to whole pesos by the tip selector; it must be part of `expectedTotalCents` (scenario 8) and is only
 * sent on a delivery paid by transfer, so cash and takeaway never carry the field at all.
 */
export function buildOrderRequest(
  values: OrderFormValues,
  lines: ReadonlyArray<Pick<CartLine, "productId" | "variantId" | "quantity" | "notes" | "unitPriceCents"> & { addons?: CartLine["addons"] }>,
  clientOrderId: string,
  expectedTotalCents: number,
  delivery: OrderDelivery | null = null,
  tipCents = 0,
  couponCode: string | null = null,
): CreateOrderRequestInput {
  const split = pesosInputCents(values.splitCash);
  const tendered = pesosInputCents(values.cashTendered);
  const common = {
    clientOrderId,
    paymentMethod: values.payment as PaymentMethod,
    expectedTotalCents,
    ...(couponCode ? { couponCode } : {}),
    ...(values.payment === "split" && typeof split === "number" ? { splitCashCents: split } : {}),
    ...((values.payment === "cash" || values.payment === "split") && typeof tendered === "number"
      ? { cashTenderedCents: tendered }
      : {}),
    ...(values.fulfillment === "delivery" && (values.payment === "transfer" || values.payment === "split")
      ? { tipCents }
      : {}),
    items: lines.map((line) => ({
      productId: line.productId,
      variantId: line.variantId,
      ...(line.addons && line.addons.length > 0 ? { addons: line.addons.map((a) => ({ ...a })) } : {}),
      quantity: line.quantity,
      notes: line.notes,
      expectedUnitPriceCents: line.unitPriceCents,
    })),
  };
  const name = values.name.trim();
  const phone = values.phone.trim();
  if (values.fulfillment !== "delivery") {
    return { ...common, fulfillment: "takeaway", customer: { name, phone, address: null }, delivery: null };
  }
  return delivery
    ? { ...common, fulfillment: "delivery", customer: { name, phone, address: null }, delivery: { ...delivery } }
    : { ...common, fulfillment: "delivery", customer: { name, phone, address: values.address.trim() }, delivery: null };
}

export type SubmitOrderResult =
  | { ok: true; status: 200 | 201; data: CreateOrderResponse }
  | {
      ok: false;
      status: number;
      code: string;
      message?: string;
      changes?: PriceChangeDetail[];
      reason?: CouponRejectReason;
      newTotalCents?: number;
      couponCode?: string;
    };

export async function submitOrder(
  apiUrl: string,
  slug: string,
  body: CreateOrderRequestInput,
  fetchImpl: typeof fetch = fetch,
): Promise<SubmitOrderResult> {
  const controller = new AbortController();
  // The abort stays armed until the body is read, so a stalled response body also times out.
  const timeoutId = setTimeout(() => controller.abort(), ORDER_SUBMIT_TIMEOUT_MS);

  try {
    const res = await fetchImpl(`${apiUrl}/api/public/menus/${slug}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (res.ok) {
      const data = (await res.json()) as CreateOrderResponse;
      return { ok: true, status: res.status as 200 | 201, data };
    }

    const err = (await res.json().catch(() => null)) as
      | (ApiErrorBody & {
          error?: {
            changes?: PriceChangeDetail[];
            reason?: CouponRejectReason;
            newTotalCents?: number;
            couponCode?: string;
          };
        })
      | null;
    return {
      ok: false,
      status: res.status,
      code: err?.error?.code ?? (res.status === 413 ? "BODY_TOO_LARGE" : "UNKNOWN"),
      message: err?.error?.message,
      changes: Array.isArray(err?.error?.changes) ? err.error.changes : undefined,
      reason: err?.error?.reason,
      newTotalCents: typeof err?.error?.newTotalCents === "number" ? err.error.newTotalCents : undefined,
      couponCode: typeof err?.error?.couponCode === "string" ? err.error.couponCode : undefined,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      status: 0,
      code: "NETWORK_ERROR",
      message: error instanceof Error ? error.message : "Error de red",
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export type ValidatePublicCouponResult =
  | { ok: true; data: CouponValidationResponse }
  | { ok: false; code: string; reason?: CouponRejectReason; message: string };

/** Whether a failed check says nothing about the coupon itself, so it is worth trying again. */
export function couponRetryable(code: string): boolean {
  return code === "RATE_LIMITED" || code === "NETWORK_ERROR" || code === "UNKNOWN" || code === "INTERNAL_ERROR";
}

/** Whether the same code could still work for this order: another cart, or a check that never finished. */
export function couponMayApplyLater(failure: { code: string; reason?: CouponRejectReason }): boolean {
  return couponRetryable(failure.code) || failure.reason === "below_minimum" || failure.reason === "no_items";
}

export async function validatePublicCoupon(
  apiUrl: string,
  slug: string,
  body: ValidateCouponRequestInput,
  fetchImpl: typeof fetch = fetch,
): Promise<ValidatePublicCouponResult> {
  try {
    const res = await fetchImpl(`${apiUrl}/api/public/menus/${slug}/coupon`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      return { ok: true, data: (await res.json()) as CouponValidationResponse };
    }
    const err = (await res.json().catch(() => null)) as
      | (ApiErrorBody & { error?: { reason?: CouponRejectReason } })
      | null;
    const code = err?.error?.code ?? "UNKNOWN";
    return {
      ok: false,
      code,
      reason: err?.error?.reason,
      message:
        code === "RATE_LIMITED"
          ? "Probaste muchas veces seguidas. Esperá un minuto y volvé a intentar."
          : code === "COUPON_REJECTED" && err?.error?.message
            ? err.error.message
            : "No pudimos revisar el cupón. Probá de nuevo en unos segundos.",
    };
  } catch {
    return { ok: false, code: "NETWORK_ERROR", message: "No pudimos revisar el cupón. Probá de nuevo en unos segundos." };
  }
}

export async function refreshMenu(
  apiUrl: string,
  slug: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PublicMenu | null> {
  try {
    const res = await fetchImpl(`${apiUrl}/api/public/menus/${slug}`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as PublicMenu | PublicMenuPaused;
    // A locale paused in the meantime has no menu to reconcile with.
    return "paused" in body ? null : body;
  } catch {
    return null;
  }
}

export const ORDER_SUBMIT_MESSAGES = {
  retry: "No pudimos enviar tu pedido. Probá de nuevo.",
  tooManyOrders: "Ya enviaste varios pedidos. Esperá unos minutos o escribile al local.",
  closed: "El local está cerrado ahora. Probá de nuevo cuando abra.",
} as const;

/** What the order page does after a failed submission (scenarios 60 and 61). Nothing is resent automatically. */
export type OrderFailureAction =
  /** The menu changed: fetch it without cache, reconcile the cart and show the new total. */
  | { kind: "refreshMenu" }
  /** The store paused: show the pause banner. */
  | { kind: "paused" }
  /** The store is outside its hours: fetch its current hours and show the closed notice. */
  | { kind: "closed" }
  /** The subtotal does not reach the minimum: show the minimum notice. */
  | { kind: "belowMinimum" }
  /** The chosen payment method is gone: refresh the methods and ask to choose again. */
  | { kind: "refreshPaymentMethods" }
  /** The chosen fulfillment is gone: refresh the fulfillments. */
  | { kind: "refreshFulfillments" }
  /** No delivery zone covers the address: explain it and offer takeaway or another address. */
  | { kind: "outOfCoverage" }
  /** The store used up its online orders of the month (spec 25): send the cart by WhatsApp instead. */
  | { kind: "orderLimit" }
  /** The coupon became invalid before submit (spec 28a): confirm sending without it or return to cart. */
  | { kind: "couponRejected" }
  /** Anything else: show this message (never the raw server or network error). */
  | { kind: "message"; message: string };

export function orderFailureAction(failure: { status: number; code: string }): OrderFailureAction {
  switch (failure.code) {
    case "COUPON_REJECTED":
      return { kind: "couponRejected" };
    // DELIVERY_LOCATION_REQUIRED: the store switched to zones while the page was open, so the fresh
    // menu brings the address card.
    case "PRICE_CHANGED":
    case "PRODUCT_UNAVAILABLE":
    case "DELIVERY_LOCATION_REQUIRED":
      return { kind: "refreshMenu" };
    case "OUT_OF_COVERAGE":
      return { kind: "outOfCoverage" };
    case "ORDER_LIMIT_REACHED":
      return { kind: "orderLimit" };
    // LOCAL_PAUSED: the locale itself was paused by a plan downgrade; the pause notice covers it.
    case "STORE_PAUSED":
    case "LOCAL_PAUSED":
      return { kind: "paused" };
    case "STORE_CLOSED":
      return { kind: "closed" };
    case "BELOW_MINIMUM":
      return { kind: "belowMinimum" };
    case "PAYMENT_METHOD_NOT_ACCEPTED":
      return { kind: "refreshPaymentMethods" };
    case "FULFILLMENT_NOT_OFFERED":
      return { kind: "refreshFulfillments" };
    case "TOO_MANY_ORDERS":
      return { kind: "message", message: ORDER_SUBMIT_MESSAGES.tooManyOrders };
    default:
      // 422, 404, 413, network error, timeout and 5xx all share the generic retry message.
      return { kind: "message", message: ORDER_SUBMIT_MESSAGES.retry };
  }
}
