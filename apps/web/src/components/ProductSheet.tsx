import { useRef, useState } from "preact/hooks";
import {
  LINE_NOTES_MAX_LENGTH,
  MAX_LINE_QUANTITY,
  formatArs,
  lineTotalCents,
  validateAddonSelections,
  type AddonSelection,
  type PricedProduct,
  type PublicAddonGroup,
} from "@menucito/shared";
import { useBackdropClose } from "../lib/backdrop-close";
import { useModalDialog } from "../lib/use-modal-dialog";
import { Stepper } from "./Stepper";

export interface ProductSheetSelection {
  variantId: string | null;
  addons: AddonSelection[];
  notes: string | null;
}

interface ProductSheetProps {
  product: PricedProduct & { id: string; name: string; description?: string };
  addonGroups: readonly PublicAddonGroup[];
  /** Called for every way of closing, including Escape. */
  onClose: () => void;
  /** Adds to the cart; returns the reason it was refused, or `null` when it worked. */
  onConfirm: (selection: ProductSheetSelection, units: number) => string | null;
}

function groupSubtitle(group: PublicAddonGroup): string {
  if (group.required && group.minQty === group.maxQty) {
    return group.minQty === 1 ? "Elegí 1 opción" : `Elegí ${group.minQty} opciones`;
  }
  if (group.required) return `Elegí entre ${group.minQty} y ${group.maxQty}`;
  return group.maxQty === 1 ? "Elegí hasta 1 opción" : `Elegí hasta ${group.maxQty} opciones`;
}

/**
 * Bottom sheet on a native modal `<dialog>`: variant radio picker, addon group accordions,
 * optional note, quantity stepper and "Agregar · $X".
 */
export function ProductSheet({ product, addonGroups, onClose, onConfirm }: ProductSheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const variantsRef = useRef<HTMLFieldSetElement>(null);
  const groupRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const availableVariants = product.variants.filter((v) => v.available);
  const [variantId, setVariantId] = useState<string | null>(() =>
    availableVariants.length === 1 ? availableVariants[0]!.id : null,
  );
  const [addonQtys, setAddonQtys] = useState<Record<string, number>>({});
  // Required groups open by default; optional groups start collapsed.
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(addonGroups.map((g) => [g.id, g.required])),
  );
  const [notes, setNotes] = useState("");
  const [units, setUnits] = useState(1);
  const [highlightVariants, setHighlightVariants] = useState(false);
  const [highlightedGroup, setHighlightedGroup] = useState<{ id: string; message: string } | null>(null);
  const [refusal, setRefusal] = useState("");

  useModalDialog(dialogRef);

  const titleId = `sheet-title-${product.id}`;
  const notesId = `sheet-notes-${product.id}`;
  const close = () => {
    dialogRef.current?.close();
    onClose();
  };

  const backdropClose = useBackdropClose(close);
  const selections: AddonSelection[] = Object.entries(addonQtys)
    .filter(([, qty]) => qty > 0)
    .map(([addonId, quantity]) => ({ addonId, quantity }));

  const needsVariant = product.variants.length > 0;
  const missingVariant = needsVariant && !variantId;
  const addonValidation = validateAddonSelections(addonGroups, selections);
  const canSubmit = !missingVariant && addonValidation.ok;
  const totalCents = missingVariant ? null : lineTotalCents(product, variantId, units, selections, addonGroups);

  const setAddonQty = (group: PublicAddonGroup, addonId: string, nextQty: number) => {
    setRefusal("");
    if (highlightedGroup?.id === group.id) setHighlightedGroup(null);
    setAddonQtys((current) => {
      const othersTotal = group.addons.reduce(
        (sum, a) => sum + (a.id === addonId ? 0 : (current[a.id] ?? 0)),
        0,
      );
      const clamped = Math.max(0, Math.min(nextQty, group.maxQty - othersTotal));
      if (clamped === 0) {
        const copy = { ...current };
        delete copy[addonId];
        return copy;
      }
      return { ...current, [addonId]: clamped };
    });
  };

  const handleConfirm = () => {
    if (missingVariant) {
      setHighlightVariants(true);
      variantsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    if (!addonValidation.ok) {
      setOpenGroups((prev) => ({ ...prev, [addonValidation.groupId]: true }));
      setHighlightedGroup({ id: addonValidation.groupId, message: addonValidation.message });
      groupRefs.current[addonValidation.groupId]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    const trimmedNotes = notes.trim();
    const reason = onConfirm({ variantId, addons: selections, notes: trimmedNotes || null }, units);
    if (reason) setRefusal(reason);
    else close();
  };

  return (
    <dialog ref={dialogRef} class="sheet" aria-labelledby={titleId} onClose={onClose} {...backdropClose}>
      <div class="sheet-panel">
        <header class="sheet-header">
          <h2 class="sheet-title" id={titleId}>
            {product.name}
          </h2>
          <button type="button" class="icon-button" aria-label="Cerrar" onClick={close}>
            <span aria-hidden="true">✕</span>
          </button>
        </header>

        {needsVariant && (
          <fieldset
            ref={variantsRef}
            class={`sheet-variants${highlightVariants ? " is-highlighted" : ""}`}
            style={
              highlightVariants
                ? { border: "2px solid #dc2626", borderRadius: "12px", padding: "12px", margin: "0 0 12px" }
                : { border: "none", padding: 0, margin: "0 0 12px" }
            }
          >
            <legend
              style={{
                fontWeight: 600,
                fontSize: "0.95rem",
                marginBottom: "8px",
                color: highlightVariants ? "#dc2626" : undefined,
              }}
            >
              Elegí una opción:
            </legend>
            <ul class="sheet-ingredients" style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {product.variants.map((variant) => {
                const disabled = !variant.available;
                const checked = variantId === variant.id;
                return (
                  <li key={variant.id} class="sheet-ingredient">
                    <label
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "12px",
                        width: "100%",
                        padding: "10px 4px",
                        cursor: disabled ? "not-allowed" : "pointer",
                        opacity: disabled ? 0.5 : 1,
                      }}
                    >
                      <span style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                        <input
                          type="radio"
                          name={`variant-${product.id}`}
                          value={variant.id}
                          checked={checked}
                          disabled={disabled}
                          onChange={() => {
                            setVariantId(variant.id);
                            setHighlightVariants(false);
                            setRefusal("");
                          }}
                        />
                        <span>{disabled ? `${variant.name} (Sin stock)` : variant.name}</span>
                      </span>
                      <span style={{ fontWeight: 600 }}>{formatArs(variant.priceCents)}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        )}

        {addonGroups.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px", margin: "0 0 12px" }}>
            {addonGroups.map((group) => {
              const isOpen = openGroups[group.id] ?? false;
              const isHighlighted = highlightedGroup?.id === group.id;
              const groupSelected = group.addons.reduce((sum, a) => sum + (addonQtys[a.id] ?? 0), 0);
              const groupRemaining = Math.max(0, group.maxQty - groupSelected);
              return (
                <div
                  key={group.id}
                  ref={(el) => {
                    groupRefs.current[group.id] = el;
                  }}
                  style={{
                    border: isHighlighted ? "2px solid #dc2626" : "1px solid #e4e4e7",
                    borderRadius: "12px",
                    overflow: "hidden",
                  }}
                >
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenGroups((prev) => ({ ...prev, [group.id]: !isOpen }))}
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                      padding: "12px",
                      background: "transparent",
                      border: "none",
                      cursor: "pointer",
                      textAlign: "left",
                      fontFamily: "inherit",
                    }}
                  >
                    <span>
                      <strong style={{ display: "block", fontSize: "0.95rem" }}>{group.title}</strong>
                      <span style={{ fontSize: "0.8rem", opacity: 0.75 }}>
                        {groupSubtitle(group)}
                        {group.required ? " · Obligatorio" : ""}
                      </span>
                    </span>
                    <span aria-hidden="true" style={{ fontSize: "0.9rem" }}>
                      {isOpen ? "▴" : "▾"}
                    </span>
                  </button>

                  {isHighlighted && (
                    <p role="alert" style={{ margin: "0 12px 8px", fontSize: "0.82rem", color: "#dc2626", fontWeight: 600 }}>
                      {highlightedGroup.message}
                    </p>
                  )}

                  {isOpen && (
                    <ul style={{ listStyle: "none", padding: "0 12px 10px", margin: 0, display: "grid", gap: "8px" }}>
                      {group.addons.map((addon) => {
                        const qty = addonQtys[addon.id] ?? 0;
                        const soldOut = !addon.available;
                        const canAddMore = !soldOut && groupRemaining > 0 && qty < addon.maxQty;
                        const priceText = addon.priceCents > 0 ? `+${formatArs(addon.priceCents)}` : "Gratis";

                        // A single-choice group swaps the selection like a radio; otherwise a full group
                        // blocks new checks until something is unchecked.
                        const singleChoice = group.maxQty === 1;
                        if (Math.min(addon.maxQty, group.maxQty) === 1) {
                          const disabled = soldOut || (!singleChoice && qty === 0 && groupRemaining === 0);
                          return (
                            <li key={addon.id}>
                              <label
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: "10px",
                                  padding: "6px 0",
                                  cursor: disabled ? "not-allowed" : "pointer",
                                  opacity: soldOut ? 0.5 : 1,
                                }}
                              >
                                <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                  <input
                                    type="checkbox"
                                    checked={qty > 0}
                                    disabled={disabled}
                                    onChange={(e) => {
                                      const checked = (e.target as HTMLInputElement).checked;
                                      if (checked && singleChoice) {
                                        for (const other of group.addons) {
                                          if (other.id !== addon.id) setAddonQty(group, other.id, 0);
                                        }
                                      }
                                      setAddonQty(group, addon.id, checked ? 1 : 0);
                                    }}
                                  />
                                  <span>{soldOut ? `${addon.name} (Sin stock)` : addon.name}</span>
                                </span>
                                <span style={{ fontSize: "0.85rem", fontWeight: 600 }}>{priceText}</span>
                              </label>
                            </li>
                          );
                        }

                        return (
                          <li
                            key={addon.id}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "10px",
                              padding: "6px 0",
                              opacity: soldOut ? 0.5 : 1,
                            }}
                          >
                            <span>
                              <span style={{ display: "block" }}>
                                {soldOut ? `${addon.name} (Sin stock)` : addon.name}
                              </span>
                              <span style={{ fontSize: "0.8rem", opacity: 0.75 }}>{priceText}</span>
                            </span>
                            <Stepper
                              name={addon.name}
                              value={qty}
                              min={0}
                              max={Math.min(addon.maxQty, qty + groupRemaining)}
                              increaseDisabled={!canAddMore}
                              onChange={(val) => setAddonQty(group, addon.id, val)}
                            />
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div style={{ margin: "12px 0" }}>
          <label for={notesId} style={{ display: "block", fontSize: "0.875rem", fontWeight: 500, marginBottom: "6px" }}>
            Nota (opcional)
          </label>
          <textarea
            id={notesId}
            rows={2}
            maxLength={LINE_NOTES_MAX_LENGTH}
            placeholder="Ej: sin sal, bien cocida..."
            value={notes}
            onInput={(event) => setNotes((event.target as HTMLTextAreaElement).value)}
            style={{
              width: "100%",
              boxSizing: "border-box",
              borderRadius: "10px",
              border: "1px solid #d4d4d8",
              padding: "8px 10px",
              fontSize: "0.9rem",
              fontFamily: "inherit",
              resize: "none",
            }}
          />
        </div>

        <div class="sheet-units">
          <span class="sheet-units-label">Cantidad</span>
          <Stepper
            name={product.name}
            value={units}
            min={1}
            max={MAX_LINE_QUANTITY}
            onChange={(value) => {
              setRefusal("");
              setUnits(value);
            }}
          />
        </div>

        {refusal && (
          <p class="sheet-refusal" role="alert">
            {refusal}
          </p>
        )}

        <button
          type="button"
          class="primary-button"
          aria-disabled={!canSubmit ? "true" : undefined}
          style={!canSubmit ? { opacity: 0.55 } : undefined}
          onClick={handleConfirm}
        >
          {totalCents !== null ? `Agregar · ${formatArs(totalCents)}` : "Agregar"}
        </button>
      </div>
    </dialog>
  );
}
