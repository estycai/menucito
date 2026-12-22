import { describe, expect, it, vi } from "vitest";
import type { WhatsappNotification } from "@menucito/shared";
import { waitForNotice } from "./whatsapp-toast";

const notice = (status: WhatsappNotification["status"], targetStatus = "ready"): WhatsappNotification =>
  ({ id: "n1", targetStatus, status }) as WhatsappNotification;

const noSleep = () => Promise.resolve();

describe("waitForNotice", () => {
  it("waits for the notice to appear and leave sending", async () => {
    const load = vi
      .fn<() => Promise<WhatsappNotification[]>>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([notice("sending")])
      .mockResolvedValue([notice("sent")]);
    expect((await waitForNotice(load, "ready", noSleep))?.status).toBe("sent");
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("returns the failure and ignores notices of other statuses", async () => {
    const load = async () => [notice("sent", "preparing"), notice("failed")];
    expect((await waitForNotice(load, "ready", noSleep))?.status).toBe("failed");
  });

  it("survives a failed read", async () => {
    const load = vi
      .fn<() => Promise<WhatsappNotification[]>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue([notice("sent")]);
    expect((await waitForNotice(load, "ready", noSleep))?.status).toBe("sent");
  });

  it("gives up when there is no notice or it never finishes", async () => {
    const missing = vi.fn(async () => [] as WhatsappNotification[]);
    expect(await waitForNotice(missing, "ready", noSleep)).toBeNull();
    expect(missing).toHaveBeenCalledTimes(6);
    expect(await waitForNotice(async () => [notice("sending")], "ready", noSleep)).toBeNull();
  });
});
