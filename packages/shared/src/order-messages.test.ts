import { describe, expect, it } from "vitest";
import {
  DEFAULT_ORDER_MESSAGES,
  ORDER_MESSAGE_BODY_MAX_LENGTH,
  ORDER_MESSAGE_MESSAGES,
  ORDER_MESSAGE_TARGET_STATUSES,
  ORDER_MESSAGE_VARIABLES,
  fillOrderMessage,
  orderMessageTemplatesSchema,
  resolveOrderMessage,
  type OrderMessageTemplate,
} from "./order-messages";

const template = (
  fulfillment: OrderMessageTemplate["fulfillment"],
  targetStatus: OrderMessageTemplate["targetStatus"],
  body: string,
): OrderMessageTemplate => ({ fulfillment, targetStatus, body });

describe("resolveOrderMessage", () => {
  const templates = [template("delivery", "preparing", "Delivery en preparación"), template("delivery", "ready", "Delivery listo")];

  it("uses the takeaway variant when the store wrote one", () => {
    const withVariant = [...templates, template("takeaway", "preparing", "Take away en preparación")];
    expect(resolveOrderMessage(withVariant, "takeaway", "preparing")).toBe("Take away en preparación");
  });

  it("falls back to the delivery message for takeaway", () => {
    expect(resolveOrderMessage(templates, "takeaway", "preparing")).toBe("Delivery en preparación");
  });

  it("uses the default of the fulfillment when the store wrote none", () => {
    expect(resolveOrderMessage(templates, "delivery", "sent")).toBe(DEFAULT_ORDER_MESSAGES.delivery.sent);
    expect(resolveOrderMessage([], "takeaway", "ready")).toBe(DEFAULT_ORDER_MESSAGES.takeaway.ready);
  });

  it("returns null for a status without notices", () => {
    expect(resolveOrderMessage([], "delivery", "new" as OrderMessageTemplate["targetStatus"])).toBeNull();
  });

  it("has a default for every status a fulfillment can reach", () => {
    expect(Object.keys(DEFAULT_ORDER_MESSAGES.delivery)).toEqual([...ORDER_MESSAGE_TARGET_STATUSES]);
    expect(Object.keys(DEFAULT_ORDER_MESSAGES.takeaway)).toEqual(
      ORDER_MESSAGE_TARGET_STATUSES.filter((status) => status !== "sent"),
    );
  });

  it("never resolves a sent message for takeaway", () => {
    expect(
      resolveOrderMessage([template("delivery", "sent", "En camino")], "takeaway", "sent"),
    ).toBeNull();
  });

  it("ignores a blank variant and uses the fallback", () => {
    const withBlank = [...templates, template("takeaway", "preparing", "   ")];
    expect(resolveOrderMessage(withBlank, "takeaway", "preparing")).toBe("Delivery en preparación");
  });

  it("returns null for a message turned off, whatever its text", () => {
    const off = [{ ...template("delivery", "ready", "Listo"), enabled: false }, { ...template("delivery", "sent", ""), enabled: false }];
    expect(resolveOrderMessage(off, "delivery", "ready")).toBeNull();
    expect(resolveOrderMessage(off, "delivery", "sent")).toBeNull();
  });

  it("keeps the switch of each fulfillment apart", () => {
    const deliveryOff = [{ ...template("delivery", "ready", "Listo"), enabled: false }];
    expect(resolveOrderMessage(deliveryOff, "takeaway", "ready")).toBe("Listo");
    const takeawayOff = [template("delivery", "ready", "Listo"), { ...template("takeaway", "ready", ""), enabled: false }];
    expect(resolveOrderMessage(takeawayOff, "takeaway", "ready")).toBeNull();
    expect(resolveOrderMessage(takeawayOff, "delivery", "ready")).toBe("Listo");
  });
});

describe("orderMessageTemplatesSchema", () => {
  it("accepts up to the nine messages and trims the bodies", () => {
    const result = orderMessageTemplatesSchema.safeParse({
      templates: [
        template("delivery", "preparing", "  Hola  "),
        template("takeaway", "ready", "Listo"),
      ],
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.templates[0]!.body).toBe("Hola");
  });

  it("rejects a repeated fulfillment and status pair", () => {
    const result = orderMessageTemplatesSchema.safeParse({
      templates: [template("delivery", "preparing", "Uno"), template("delivery", "preparing", "Dos")],
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]!.message).toBe(ORDER_MESSAGE_MESSAGES.duplicate);
  });

  it("rejects takeaway + sent", () => {
    const result = orderMessageTemplatesSchema.safeParse({
      templates: [template("takeaway", "sent", "En camino")],
    });
    expect(result.success).toBe(false);
  });

  it(`rejects a body over ${ORDER_MESSAGE_BODY_MAX_LENGTH} characters`, () => {
    const result = orderMessageTemplatesSchema.safeParse({
      templates: [template("delivery", "preparing", "a".repeat(ORDER_MESSAGE_BODY_MAX_LENGTH + 1))],
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]!.message).toBe(ORDER_MESSAGE_MESSAGES.bodyTooLong);
  });

  it("rejects more than nine messages", () => {
    const result = orderMessageTemplatesSchema.safeParse({
      templates: Array.from({ length: 10 }, () => template("delivery", "preparing", "Hola")),
    });
    expect(result.success).toBe(false);
  });
});

describe("ORDER_MESSAGE_VARIABLES", () => {
  it("lists the four variables with their meaning", () => {
    expect(ORDER_MESSAGE_VARIABLES.map((variable) => variable.token)).toEqual([
      "{nombre}",
      "{numero}",
      "{total}",
      "{local}",
    ]);
  });
});

describe("fillOrderMessage", () => {
  it("replaces the four variables and leaves unknown tokens untouched", () => {
    expect(
      fillOrderMessage("Hola {nombre}, el pedido #{numero} de {local} sale {total}. {otro}", {
        customerName: "Juan",
        number: 12,
        totalCents: 1_250_000,
        restaurantName: "Lo de Marta",
      }),
    ).toBe("Hola Juan, el pedido #12 de Lo de Marta sale $12.500. {otro}");
  });
});
