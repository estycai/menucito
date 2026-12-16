import { describe, expect, it } from "vitest";
import { authTrustedOrigins, isLocalAuthUrl } from "../src/auth";

describe("auth origins (21a)", () => {
  it("adds the Vite dev origin only for a local admin", () => {
    expect(authTrustedOrigins("http://localhost:5173")).toEqual(["http://localhost:5173", "http://localhost:5173"]);
    expect(authTrustedOrigins("https://app.salecomanda.com")).toEqual(["https://app.salecomanda.com"]);
  });

  it("detects local URLs", () => {
    expect(isLocalAuthUrl("http://127.0.0.1:8787")).toBe(true);
    expect(isLocalAuthUrl("https://app-staging.salecomanda.com")).toBe(false);
    expect(isLocalAuthUrl("not a url")).toBe(false);
  });
});
