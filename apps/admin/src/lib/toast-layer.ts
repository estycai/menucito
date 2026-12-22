/** Id of the element that wraps the toasts (see `OrderToaster`). */
export const TOAST_LAYER_ID = "toast-layer";

/**
 * Puts the toasts above an open modal `<dialog>`. Dialogs live in the browser's top layer, which no
 * z-index can beat, so the toasts are a popover that is shown again to go on top of the latest one.
 */
export function raiseToasts(): void {
  if (typeof document === "undefined") return;
  const layer = document.getElementById(TOAST_LAYER_ID);
  if (!layer || typeof layer.showPopover !== "function") return;
  if (layer.matches(":popover-open")) layer.hidePopover();
  layer.showPopover();
}
