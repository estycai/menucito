import { describe, expect, it } from "vitest";
import type { TransferTarget } from "@menucito/shared";
import { formatProductTargetNote, formatTargetMenuSummary, formatTransferFooterSummary } from "./catalog";

const baseTarget = (overrides: Partial<TransferTarget>): TransferTarget => ({
  id: "loc-2",
  name: "EbBurger Zona 2",
  slug: "ebburger-zona-2",
  logoUrl: null,
  status: "ok",
  categories: [],
  productCount: 0,
  ...overrides,
});

describe("20b menu transfer helpers", () => {
  it("formats target menu category summaries", () => {
    expect(formatTargetMenuSummary([])).toBe("Menú vacío");
    expect(formatTargetMenuSummary([{ id: "1", name: "Hamburguesas", productCount: 4 }])).toBe("Ya tiene Hamburguesas");
    expect(
      formatTargetMenuSummary([
        { id: "1", name: "Hamburguesas", productCount: 4 },
        { id: "2", name: "Papas", productCount: 2 },
      ]),
    ).toBe("Ya tiene Hamburguesas y Papas");
    expect(
      formatTargetMenuSummary([
        { id: "1", name: "Hamburguesas", productCount: 4 },
        { id: "2", name: "Papas", productCount: 2 },
        { id: "3", name: "Bebidas", productCount: 3 },
      ]),
    ).toBe("Ya tiene Hamburguesas, Papas y 1 más");
  });

  it("formats single-product preflight notes", () => {
    expect(formatProductTargetNote(baseTarget({ status: "ok" }), "Hamburguesas")).toBe(
      "Listo para agregar en Hamburguesas",
    );
    expect(formatProductTargetNote(baseTarget({ status: "exists" }), "Hamburguesas")).toBe(
      "Ya existe un producto con ese nombre",
    );
    expect(
      formatProductTargetNote(
        baseTarget({ status: "missingCategory", missingCategoryName: "Postres" }),
        "Postres",
      ),
    ).toBe("No tiene la categoría Postres: la creamos");
    expect(formatProductTargetNote(baseTarget({ status: "paused" }), "Hamburguesas")).toBe("Pausado");
  });

  it("formats import and export footer summaries", () => {
    expect(formatTransferFooterSummary("export", 0, ["EbBurger Zona 2"])).toBe("");
    expect(formatTransferFooterSummary("export", 3, [])).toBe("");
    expect(formatTransferFooterSummary("import", 1, ["EbBurger Centro"])).toBe("1 categoría desde EbBurger Centro");
    expect(formatTransferFooterSummary("export", 3, ["EbBurger Zona 2"])).toBe("3 categorías a EbBurger Zona 2");
    expect(formatTransferFooterSummary("export", 2, ["Zona 2", "Zona 3"])).toBe("2 categorías a Zona 2 y Zona 3");
    expect(formatTransferFooterSummary("export", 4, ["Z2", "Z3", "Z4"])).toBe("4 categorías a 3 locales");
  });
});
