import { describe, expect, it } from "vitest";
import { addLocaleAction, extraLocaleConfirmText, planComparison, planFeatures, planHas, requiredPlanFor } from "./plans";

const account = (plan: string, used: number, max: number | null) => ({
  plan,
  localesUsage: { used, max, canAdd: max === null || used < max },
});

describe("addLocaleAction", () => {
  it("adds while there is room", () => {
    expect(addLocaleAction(account("pro", 1, 2))).toBe("add");
    expect(addLocaleAction(account("free", 3, null))).toBe("add");
  });

  it("sends a Gratis or Común owner at the cap to the plans page", () => {
    expect(addLocaleAction(account("free", 1, 1))).toBe("upgrade");
    expect(addLocaleAction(account("basic", 1, 1))).toBe("upgrade");
  });

  it("offers a Pro owner at the cap an extra locale", () => {
    expect(addLocaleAction(account("pro", 2, 2))).toBe("extra");
  });

  it("asks for contact when an override is above what Pro includes", () => {
    expect(addLocaleAction(account("basic", 5, 5))).toBe("contact");
  });
});

describe("extra locale confirmation", () => {
  it("shows the new monthly charge with one more extra locale", () => {
    expect(extraLocaleConfirmText(0)).toMatch(/^Tu plan pasa a \$\s?14\.980 por mes desde el próximo cobro\.$/);
  });
});

describe("plan features", () => {
  it("points each lock to the cheapest plan that unlocks it", () => {
    expect(requiredPlanFor("cashRegister")).toBe("basic");
    expect(requiredPlanFor("deliveryZones")).toBe("basic");
    expect(requiredPlanFor("reports")).toBe("pro");
    expect(planHas("free", "customers")).toBe(false);
    expect(planHas("unknown", "cashRegister")).toBe(false);
  });

  it("lists the locale cap only on Pro", () => {
    expect(planFeatures("pro")).toContain("Hasta 2 locales");
    expect(planFeatures("free").some((line) => line.includes("locales"))).toBe(false);
    expect(planFeatures("basic").some((line) => line.includes("locales"))).toBe(false);
  });

  it("compares the three plans", () => {
    expect(planComparison().find((r) => r.label === "Locales")?.cells).toEqual({
      free: { text: "1" },
      basic: { text: "1" },
      pro: { text: "2 + extras" },
    });
    expect(planComparison().find((r) => r.label === "Pedidos online por mes")?.cells.free).toEqual({ text: "Hasta 50" });
  });
});
