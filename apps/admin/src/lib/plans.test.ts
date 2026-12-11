import { describe, expect, it } from "vitest";
import { addLocaleAction, planComparison, planFeatures } from "./plans";

const usage = (used: number, max: number | null) => ({ localesUsage: { used, max, canAdd: max === null || used < max } });

describe("addLocaleAction", () => {
  it("adds while there is room", () => {
    expect(addLocaleAction(usage(1, 2))).toBe("add");
    expect(addLocaleAction(usage(3, null))).toBe("add");
  });

  it("sends a Free owner at the cap to the plans page", () => {
    expect(addLocaleAction(usage(1, 1))).toBe("upgrade");
  });

  it("asks a Pro owner at the cap (or above it by override) to get in touch", () => {
    expect(addLocaleAction(usage(2, 2))).toBe("contact");
    expect(addLocaleAction(usage(5, 5))).toBe("contact");
  });
});

describe("locale cap on the plans page (spec 20c, story 2)", () => {
  it("lists Pro's locale cap and leaves it out of Free", () => {
    expect(planFeatures("pro")).toContain("Hasta 2 locales");
    expect(planFeatures("basic").some((line) => line.includes("local"))).toBe(false);
    expect(planComparison().find((row) => row.label === "Locales")).toEqual({
      label: "Locales",
      free: { text: "1" },
      premium: { text: "Hasta 2" },
    });
  });
});
