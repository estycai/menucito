/** The file to use from a drop or a paste: the first image, else the first file (so its error shows). */
export function pickImageFile<T extends { type: string }>(files: ArrayLike<T>): T | null {
  const list = Array.from(files);
  return list.find((file) => file.type.startsWith("image/")) ?? list[0] ?? null;
}

/** Whether a drag carries files from outside the page (not text or an element of the page). */
export function dragHasFiles(transfer: { types: readonly string[] } | null): boolean {
  return transfer?.types.includes("Files") ?? false;
}

/**
 * Whether a paste is the text of a field being typed in. Office apps copy an image next to the
 * text; inside a field the text wins.
 */
export function isTextPaste(types: readonly string[], inTextField: boolean): boolean {
  return inTextField && types.includes("text/plain");
}
