import {
  BETWEEN_STREETS_MAX_LENGTH,
  DELIVERY_ADDRESS_MESSAGES,
  FULFILLMENTS,
  MANUAL_ORDER_SOURCES,
  ORDER_ADDRESS_MAX_LENGTH,
  ORDER_MESSAGES,
  ORDER_NAME_MAX_LENGTH,
  ORDER_NOTES_MAX_LENGTH,
  ORDERS_MESSAGES,
  normalizeArWhatsapp,
  type CreateManualOrderRequestInput,
  type Fulfillment,
  type ManualOrderSource,
  type OrderDelivery,
  type PaymentMethod,
} from "@menucito/shared";
import { z } from "zod";
import type { CartLine } from "@menucito/shared";

/** Fields of the "Detalles" step of "Nuevo pedido". */
export const newOrderDetailsSchema = z
  .object({
    fulfillment: z.enum(FULFILLMENTS, ORDER_MESSAGES.fulfillmentRequired),
    customerName: z
      .string()
      .trim()
      .min(1, ORDERS_MESSAGES.manualNameRequired)
      .max(ORDER_NAME_MAX_LENGTH, ORDER_MESSAGES.nameTooLong),
    customerPhone: z
      .string()
      .trim()
      .min(1, ORDERS_MESSAGES.manualPhoneRequired)
      .refine((value) => value === "" || normalizeArWhatsapp(value) !== null, ORDERS_MESSAGES.phoneInvalid),
    address: z.string().trim().max(ORDER_ADDRESS_MAX_LENGTH, ORDER_MESSAGES.addressTooLong),
    betweenStreets: z.string().trim().max(BETWEEN_STREETS_MAX_LENGTH, DELIVERY_ADDRESS_MESSAGES.betweenStreetsTooLong),
    source: z.enum(MANUAL_ORDER_SOURCES, ORDERS_MESSAGES.manualSourceInvalid),
    notes: z.string().trim().max(ORDER_NOTES_MAX_LENGTH, ORDERS_MESSAGES.notesTooLong),
    whatsappConsent: z.boolean(),
  })
  .superRefine((value, ctx) => {
    if (value.customerPhone === "") {
      ctx.addIssue({ code: "custom", message: ORDERS_MESSAGES.manualPhoneRequired, path: ["customerPhone"] });
    } else if (!normalizeArWhatsapp(value.customerPhone)) {
      ctx.addIssue({ code: "custom", message: ORDERS_MESSAGES.phoneInvalid, path: ["customerPhone"] });
    }
    if (value.fulfillment === "delivery" && value.address === "") {
      ctx.addIssue({ code: "custom", message: ORDER_MESSAGES.addressRequired, path: ["address"] });
    }
  });

export type NewOrderDetails = z.infer<typeof newOrderDetailsSchema>;

/** Whole form of the popup: the details plus the payment choices of the second step. */
export interface NewOrderFormValues extends NewOrderDetails {
  paymentMethod: PaymentMethod;
  /** Pesos typed in "En efectivo" (split). */
  splitCash: string;
  /** Pesos typed in "¿Con cuánto abonás?". */
  cashTendered: string;
  /** Courier tip in ARS cents; only kept when `canHaveTip`. */
  tipCents: number;
  markPaid: boolean;
}

/** Whole pesos typed in a cash field, in cents: `undefined` empty, `null` invalid. */
export function pesosToCents(value: string): number | null | undefined {
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (!/^\d+$/.test(trimmed)) return null;
  return Number(trimmed) * 100;
}

/**
 * The typed address of a `flat` store with its cross streets, which only `zones` orders store apart:
 * "Mitre 123 (entre Belgrano y Moreno)".
 */
export function addressWithBetweenStreets(address: string, betweenStreets: string): string {
  const between = betweenStreets.trim();
  return between ? `${address.trim()} (entre ${between})` : address.trim();
}

export const BETWEEN_STREETS_TOO_LONG_FLAT = `La dirección y las entrecalles juntas pueden tener hasta ${ORDER_ADDRESS_MAX_LENGTH} caracteres`;

export interface ManualOrderBodyInput {
  values: NewOrderFormValues;
  lines: readonly CartLine[];
  clientOrderId: string;
  delivery: OrderDelivery | null;
  totalCents: number;
  tipCents: number;
  splitCashCents: number | null;
  cashTenderedCents: number | null;
  couponCode?: string | null;
}

/** Body of `POST /api/orders` built from the form and the cart, without anything the API recomputes. */
export function buildManualOrderBody({
  values,
  lines,
  clientOrderId,
  delivery,
  totalCents,
  tipCents,
  splitCashCents,
  cashTenderedCents,
  couponCode,
}: ManualOrderBodyInput): CreateManualOrderRequestInput {
  const notes = values.notes.trim();
  const phone = values.customerPhone.trim();
  const between = values.betweenStreets.trim();
  // A geocoded address keeps the cross streets in their own field; a typed one carries them inline.
  const address = delivery ? values.address.trim() : addressWithBetweenStreets(values.address, between);
  return {
    items: lines.map((line) => ({
      productId: line.productId,
      variantId: line.variantId,
      ...(line.addons && line.addons.length > 0 ? { addons: line.addons.map((a) => ({ ...a })) } : {}),
      quantity: line.quantity,
      notes: line.notes,
      expectedUnitPriceCents: line.unitPriceCents,
    })),
    customer: {
      name: values.customerName.trim(),
      phone: phone,
      ...(values.fulfillment === "delivery" || address ? { address: address || null } : {}),
    },
    fulfillment: values.fulfillment,
    paymentMethod: values.paymentMethod,
    ...(values.paymentMethod === "split" && splitCashCents !== null ? { splitCashCents } : {}),
    ...(values.paymentMethod !== "transfer" && cashTenderedCents !== null ? { cashTenderedCents } : {}),
    source: values.source,
    ...(notes ? { notes } : {}),
    markPaid: values.markPaid,
    whatsappConsent: values.whatsappConsent,
    clientOrderId,
    expectedTotalCents: totalCents,
    tipCents,
    ...(couponCode ? { couponCode } : {}),
    ...(values.fulfillment === "delivery" && delivery
      ? { delivery: { ...delivery, betweenStreets: between || null } }
      : {}),
  };
}

/** A close with products loaded loses the order, so it asks first (spec 15b, story 29). */
export function shouldConfirmClose(lines: readonly CartLine[]): boolean {
  return lines.length > 0;
}

/** Whether both fulfillments are offered; the popup opens with one of them. */
export function offeredFulfillments(delivery: boolean, takeaway: boolean): Fulfillment[] {
  return [...(delivery ? (["delivery"] as const) : []), ...(takeaway ? (["takeaway"] as const) : [])];
}

export type { ManualOrderSource };
