import { describe, expect, it } from "vitest";
import { customerFiltersFromSearch, customerQueryString, searchWithCustomerFilters } from "./customers";

describe("inactive customers view in the URL", () => {
  it("reads the view and its days, and ignores the order dates", () => {
    const filters = customerFiltersFromSearch(new URLSearchParams("vista=inactivos&dias=45&desde=2026-01-01"));
    expect(filters).toMatchObject({ view: "inactive", inactiveDays: 45, sort: "last", dir: "asc" });
    expect(filters.from).toBeUndefined();
    expect(customerQueryString(filters)).toBe("inactiveDays=45");
  });

  it("falls back to 30 days when the value is missing or invalid", () => {
    for (const days of ["", "&dias=0", "&dias=abc", "&dias=3651"]) {
      expect(customerFiltersFromSearch(new URLSearchParams(`vista=inactivos${days}`)).inactiveDays).toBe(30);
    }
  });

  it("drops the view params when going back to all the customers", () => {
    const search = new URLSearchParams("vista=inactivos&dias=45&q=ana");
    const next = searchWithCustomerFilters(search, { q: "ana", sort: "orders", dir: "desc", page: 1 });
    expect(next.toString()).toBe("q=ana");
  });
});
