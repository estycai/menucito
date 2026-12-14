import { describe, expect, it } from "vitest";
import { PRODUCT_GONE_STATE, PRODUCT_SAVED_STATE, createdProductState, menuNotice } from "./menu-notice";

describe("menuNotice", () => {
  it("recognizes the states the editor sets", () => {
    expect(menuNotice(PRODUCT_SAVED_STATE)).toBe("saved");
    expect(menuNotice(PRODUCT_GONE_STATE)).toBe("gone");
  });

  it("ignores any other state", () => {
    expect(menuNotice(null)).toBeNull();
    expect(menuNotice(undefined)).toBeNull();
    expect(menuNotice("saved")).toBeNull();
    expect(menuNotice({ notice: "other" })).toBeNull();
    expect(menuNotice({})).toBeNull();
  });
});

describe("createdProductState", () => {
  it("reads the photo flag", () => {
    expect(createdProductState({ photoError: true })).toEqual({ photoError: true });
    expect(createdProductState({ photoError: false })).toEqual({ photoError: false });
  });

  it("treats missing, foreign or malformed state as nothing", () => {
    const nothing = { photoError: false };
    expect(createdProductState(null)).toEqual(nothing);
    expect(createdProductState("x")).toEqual(nothing);
    expect(createdProductState({ notice: "saved" })).toEqual(nothing);
    expect(createdProductState({ photoError: "yes" })).toEqual(nothing);
  });
});
