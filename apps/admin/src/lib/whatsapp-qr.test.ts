import { describe, expect, it } from "vitest";
import type { WhatsappQrLink, WhatsappQrSession } from "@menucito/shared";
import { formatPairingCode, qrStep } from "./whatsapp-qr";

const link = (overrides: Partial<WhatsappQrLink>): WhatsappQrLink => ({
  state: "starting",
  qr: null,
  code: null,
  expiresAt: null,
  error: null,
  ...overrides,
});
const session = (status: WhatsappQrSession["status"], statusDetail: string | null = null): WhatsappQrSession => ({
  status,
  phone: null,
  statusDetail,
  autoSend: true,
  connectedAt: null,
});

describe("qrStep", () => {
  it("follows the link until the API confirms it", () => {
    expect(qrStep(undefined).kind).toBe("waiting");
    expect(qrStep({ session: session("linking"), link: link({}) }).kind).toBe("waiting");
    expect(qrStep({ session: session("linking"), link: link({ state: "qr", qr: "data:x" }) })).toEqual({ kind: "qr", image: "data:x" });
    expect(qrStep({ session: session("linking"), link: link({ state: "code", code: "ABCD1234" }) })).toEqual({ kind: "code", code: "ABCD1234" });
    // Linked in the phone, not accepted by the API yet: it can still be refused.
    expect(qrStep({ session: session("linking"), link: link({ state: "connected" }) }).kind).toBe("pairing");
    expect(qrStep({ session: session("connected"), link: link({ state: "connected" }) }).kind).toBe("connected");
  });

  it("explains why it stopped", () => {
    expect(qrStep({ session: session("linking"), link: link({ state: "stopped", error: "in_use" }) })).toEqual({
      kind: "error",
      message: "Ese número ya está conectado en otro local.",
    });
    expect(qrStep({ session: null, link: link({ state: "idle" }) }).kind).toBe("error");
    expect(qrStep({ session: session("restricted", "Motivo"), link: link({ state: "connected" }) })).toEqual({
      kind: "error",
      message: "Motivo",
    });
  });
});

it("formats the code like WhatsApp", () => {
  expect(formatPairingCode("ABCD1234")).toBe("ABCD-1234");
});
