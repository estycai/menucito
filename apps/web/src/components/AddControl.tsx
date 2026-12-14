import { useEffect, useRef, useState } from "preact/hooks";
import { MAX_LINE_QUANTITY, lineKey, type PublicAddonGroup } from "@menucito/shared";
import type { CatalogProduct } from "../lib/catalog";
import { useCart } from "../lib/use-cart";
import { useMenuHours } from "../lib/use-menu-hours";
import { ProductSheet, type ProductSheetSelection } from "./ProductSheet";
import { Stepper } from "./Stepper";

const CLOSED_MESSAGE = "Ahora no tomamos pedidos.";

interface AddControlProps {
  slug: string;
  product: CatalogProduct;
  addonGroups?: PublicAddonGroup[];
}

/**
 * The add control of one available product. A product without variants or addon groups gets an
 * "Agregar" button that turns into a − N + stepper; one with variants or addon groups opens the sheet.
 */
export function AddControl({ slug, product, addonGroups = [] }: AddControlProps) {
  const { state, store } = useCart(slug);
  const closed = useMenuHours()?.canOrder === false;
  const [sheetOpen, setSheetOpen] = useState(false);
  const [refusal, setRefusal] = useState("");
  const addRef = useRef<HTMLButtonElement>(null);
  const stepperRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<"add" | "stepper" | null>(null);

  const customizable = product.variants.length > 0 || addonGroups.length > 0;
  const plainKey = lineKey(product.id, null, null);
  const plainLine = state.lines.find((line) => line.key === plainKey);
  const inCart = state.lines.filter((line) => line.productId === product.id).reduce((sum, line) => sum + line.quantity, 0);
  const showStepper = !customizable && plainLine !== undefined;

  // The control that had focus disappears when the button turns into a stepper and back.
  useEffect(() => {
    if (pendingFocus.current === "stepper") stepperRef.current?.querySelectorAll("button")[1]?.focus();
    if (pendingFocus.current === "add") addRef.current?.focus();
    pendingFocus.current = null;
  }, [showStepper]);

  const tryAdd = (selection: ProductSheetSelection, units: number): string | null => {
    // The sheet may have been open when the store closed.
    if (closed) return CLOSED_MESSAGE;
    const result = store.add(product, selection, units, addonGroups);
    return result.ok ? null : result.message;
  };

  if (showStepper && plainLine) {
    return (
      <div class="add-control" ref={stepperRef}>
        <Stepper
          name={product.name}
          value={plainLine.quantity}
          min={0}
          max={MAX_LINE_QUANTITY}
          increaseDisabled={closed}
          onChange={(value) => {
            if (value === 0) pendingFocus.current = "add";
            store.setQuantity(plainLine.key, value);
          }}
        />
      </div>
    );
  }

  return (
    <div class="add-control">
      {customizable && inCart > 0 && (
        <span class="in-cart" aria-live="polite">
          En tu pedido: {inCart}
        </span>
      )}
      <button
        type="button"
        class="add-button"
        ref={addRef}
        aria-label={`Agregar ${product.name}`}
        aria-haspopup={customizable ? "dialog" : undefined}
        disabled={closed}
        onClick={() => {
          setRefusal("");
          if (customizable) {
            setSheetOpen(true);
            return;
          }
          const reason = tryAdd({ variantId: null, addons: [], notes: null }, 1);
          if (reason) setRefusal(reason);
          else pendingFocus.current = "stepper";
        }}
      >
        Agregar
      </button>
      {refusal && (
        <p class="add-refusal" role="alert">
          {refusal}
        </p>
      )}
      {sheetOpen && (
        <ProductSheet
          product={product}
          addonGroups={addonGroups}
          onConfirm={tryAdd}
          onClose={() => {
            setSheetOpen(false);
            addRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}
