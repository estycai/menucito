import { z } from "zod";
import { formatArs } from "./catalog";

/** Messages the store keeps for each status change, one set for delivery and one for takeaway. */
export const ORDER_MESSAGE_FULFILLMENTS = ["delivery", "takeaway"] as const;
export type OrderMessageFulfillment = (typeof ORDER_MESSAGE_FULFILLMENTS)[number];

/**
 * Statuses a message can be written for. The key is the destination status, not the pair: statuses can
 * be skipped forward, so the message that applies is the one of the status the order reaches.
 */
export const ORDER_MESSAGE_TARGET_STATUSES = ["preparing", "ready", "sent", "delivered", "cancelled"] as const;
export type OrderMessageTargetStatus = (typeof ORDER_MESSAGE_TARGET_STATUSES)[number];

export const ORDER_MESSAGE_BODY_MAX_LENGTH = 1000;
/** 5 delivery messages plus 4 takeaway ones; takeaway can never be `sent`. */
export const ORDER_MESSAGE_MAX_TEMPLATES = 9;

export const ORDER_MESSAGE_VARIABLES = [
  { token: "{nombre}", description: "nombre del cliente" },
  { token: "{numero}", description: "número del pedido" },
  { token: "{total}", description: "total del pedido" },
  { token: "{local}", description: "nombre del local" },
] as const;

export const ORDER_MESSAGE_MESSAGES = {
  bodyTooLong: `El mensaje no puede tener más de ${ORDER_MESSAGE_BODY_MAX_LENGTH} caracteres`,
  duplicate: "Hay mensajes repetidos para el mismo estado y modalidad",
  tooMany: `No se pueden guardar más de ${ORDER_MESSAGE_MAX_TEMPLATES} mensajes`,
  fulfillmentInvalid: "Modalidad inválida",
  targetStatusInvalid: "Estado destino inválido",
  takeawaySent: "Los pedidos de Take Away no se envían",
} as const;

export interface OrderMessageTemplate {
  fulfillment: OrderMessageFulfillment;
  targetStatus: OrderMessageTargetStatus;
  body: string;
  /** `false`: reaching this status sends nothing for this fulfillment. Missing means `true`. */
  enabled?: boolean;
}

export interface OrderMessageTemplateList {
  templates: OrderMessageTemplate[];
}

export const orderMessageTemplateSchema = z
  .object({
    fulfillment: z.enum(ORDER_MESSAGE_FULFILLMENTS, ORDER_MESSAGE_MESSAGES.fulfillmentInvalid),
    targetStatus: z.enum(ORDER_MESSAGE_TARGET_STATUSES, ORDER_MESSAGE_MESSAGES.targetStatusInvalid),
    // Empty is allowed: the service only stores those rows when the message is turned off.
    body: z.string().trim().max(ORDER_MESSAGE_BODY_MAX_LENGTH, ORDER_MESSAGE_MESSAGES.bodyTooLong),
    enabled: z.boolean().optional(),
  })
  .superRefine((template, ctx) => {
    if (template.fulfillment === "takeaway" && template.targetStatus === "sent") {
      ctx.addIssue({ code: "custom", message: ORDER_MESSAGE_MESSAGES.takeawaySent, path: ["targetStatus"] });
    }
  });

/** Body of `PUT /api/order-messages`: the complete list, without repeated (fulfillment, status) pairs. */
export const orderMessageTemplatesSchema = z
  .object({
    templates: z.array(orderMessageTemplateSchema).max(ORDER_MESSAGE_MAX_TEMPLATES, ORDER_MESSAGE_MESSAGES.tooMany),
  })
  .superRefine(({ templates }, ctx) => {
    const seen = new Set<string>();
    templates.forEach((template, index) => {
      const key = `${template.fulfillment}:${template.targetStatus}`;
      if (seen.has(key)) {
        ctx.addIssue({ code: "custom", message: ORDER_MESSAGE_MESSAGES.duplicate, path: ["templates", index] });
      }
      seen.add(key);
    });
  });

export type OrderMessageTemplatesInput = z.infer<typeof orderMessageTemplatesSchema>;

/** Messages sent when the store wrote none, so notices work right after connecting WhatsApp. */
export const DEFAULT_ORDER_MESSAGES: Record<
  OrderMessageFulfillment,
  Partial<Record<OrderMessageTargetStatus, string>>
> = {
  delivery: {
    preparing: "Hola {nombre}, tu pedido #{numero} de {local} ya está en preparación.",
    ready: "Hola {nombre}, tu pedido #{numero} de {local} ya está listo.",
    sent: "Hola {nombre}, tu pedido #{numero} de {local} está en camino.",
    delivered: "Hola {nombre}, tu pedido #{numero} fue entregado. ¡Gracias por elegir {local}!",
    cancelled: "Hola {nombre}, tu pedido #{numero} de {local} fue cancelado.",
  },
  takeaway: {
    preparing: "Hola {nombre}, tu pedido #{numero} de {local} ya está en preparación.",
    ready: "Hola {nombre}, tu pedido #{numero} de {local} ya está listo para retirar.",
    delivered: "Hola {nombre}, tu pedido #{numero} fue entregado. ¡Gracias por elegir {local}!",
    cancelled: "Hola {nombre}, tu pedido #{numero} de {local} fue cancelado.",
  },
};

/**
 * The message to send for `targetStatus`: the one written for the fulfillment, then (for takeaway) the
 * one written for delivery, then the default. `null` when the status has no notice or the store turned it
 * off; each fulfillment has its own switch, so turning delivery off does not silence takeaway.
 */
export function resolveOrderMessage(
  templates: readonly OrderMessageTemplate[],
  fulfillment: OrderMessageFulfillment,
  targetStatus: OrderMessageTargetStatus,
): string | null {
  if (fulfillment === "takeaway" && targetStatus === "sent") return null;
  const turnedOff = templates.some(
    (template) =>
      template.fulfillment === fulfillment && template.targetStatus === targetStatus && template.enabled === false,
  );
  if (turnedOff) return null;

  const find = (wanted: OrderMessageFulfillment) =>
    templates.find(
      (template) =>
        template.fulfillment === wanted && template.targetStatus === targetStatus && template.body.trim() !== "",
    )?.body ?? null;

  return (
    find(fulfillment) ??
    (fulfillment === "takeaway" ? find("delivery") : null) ??
    DEFAULT_ORDER_MESSAGES[fulfillment][targetStatus] ??
    null
  );
}

/** Values of the four variables of a message body. */
export interface OrderMessageValues {
  customerName: string;
  number: number;
  totalCents: number;
  restaurantName: string;
}

/** Replaces `{nombre}`, `{numero}`, `{total}` and `{local}`; an unknown token is left untouched. */
export function fillOrderMessage(body: string, values: OrderMessageValues): string {
  const replacements: Record<string, string> = {
    "{nombre}": values.customerName,
    "{numero}": String(values.number),
    "{total}": formatArs(values.totalCents),
    "{local}": values.restaurantName,
  };
  return body.replace(/\{(?:nombre|numero|total|local)\}/g, (token) => replacements[token] ?? token);
}
