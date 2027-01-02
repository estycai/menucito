import { describe, expect, it } from "vitest";
import { dragHasFiles, isTextPaste, pickImageFile } from "./image-drop";

describe("pickImageFile", () => {
  it("prefers the first image", () => {
    const pdf = { type: "application/pdf" };
    const png = { type: "image/png" };
    expect(pickImageFile([pdf, png, { type: "image/webp" }])).toBe(png);
  });

  it("falls back to the first file so the caller can report it", () => {
    const pdf = { type: "application/pdf" };
    expect(pickImageFile([pdf])).toBe(pdf);
  });

  it("returns null without files", () => {
    expect(pickImageFile([])).toBeNull();
  });
});

describe("dragHasFiles", () => {
  it("ignores text drags", () => {
    expect(dragHasFiles({ types: ["Files"] })).toBe(true);
    expect(dragHasFiles({ types: ["text/plain"] })).toBe(false);
    expect(dragHasFiles(null)).toBe(false);
  });
});

describe("isTextPaste", () => {
  it("keeps text pastes inside a field", () => {
    expect(isTextPaste(["text/plain", "Files"], true)).toBe(true);
  });

  it("takes the image outside a field, or when there is no text", () => {
    expect(isTextPaste(["text/plain", "Files"], false)).toBe(false);
    expect(isTextPaste(["text/html", "Files"], true)).toBe(false);
  });
});
