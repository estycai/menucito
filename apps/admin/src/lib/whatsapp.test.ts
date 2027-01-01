import { describe, expect, it } from "vitest";
import type { OrderMessageTemplate, OrderSummary, WhatsappNoticeConfig } from "@menucito/shared";
import { sendsAutomaticNotice } from "./whatsapp";

const template = (targetStatus: OrderMessageTemplate["targetStatus"], body: string): OrderMessageTemplate => ({
  fulfillment: "takeaway",
  targetStatus,
  body,
});

const config = (overrides: Partial<WhatsappNoticeConfig> = {}): WhatsappNoticeConfig => ({
  available: true,
  connected: true,
  disconnected: false,
  autoSend: true,
  needsRecentMessage: true,
  templates: [template("preparing", "Hola {nombre}, el pedido #{numero} de {local} está listo. Total {total}")],
  ...overrides,
});

const order = (overrides: Partial<OrderSummary> = {}): OrderSummary =>
  ({
    id: "o1",
    number: 12,
    customerName: "Juan",
    customerPhone: "5491155551234",
    totalCents: 900_000,
    fulfillment: "takeaway",
    whatsappOptIn: true,
    whatsappWindowOpen: false,
    ...overrides,
  }) as OrderSummary;

describe("sendsAutomaticNotice", () => {
  it("needs the window open; the default message is enough", () => {
    const open = order({ whatsappWindowOpen: true });
    expect(sendsAutomaticNotice(open, "ready", config({ templates: [] }))).toBe(true);
    expect(sendsAutomaticNotice(order(), "ready", config())).toBe(false);
    // By QR nobody has to write first.
    expect(sendsAutomaticNotice(order(), "ready", config({ needsRecentMessage: false }))).toBe(true);
    expect(sendsAutomaticNotice(open, "ready", config({ autoSend: false }))).toBe(false);
    expect(sendsAutomaticNotice({ ...open, whatsappOptIn: false }, "ready", config())).toBe(false);
    expect(sendsAutomaticNotice(open, "ready", config({ connected: false }))).toBe(false);
    expect(sendsAutomaticNotice(open, "ready", config({ available: false }))).toBe(false);
    expect(sendsAutomaticNotice(open, "new", config())).toBe(false);
    expect(sendsAutomaticNotice(open, "ready", undefined)).toBe(false);
  });
});
