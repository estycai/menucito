import { useRef, useState } from "react";
import {
  LINE_NOTES_MAX_LENGTH,
  MAX_LINE_QUANTITY,
  formatArs,
  lineTotalCents,
  validateAddonSelections,
  type AddonSelection,
  type PublicAddonGroup,
  type PublicMenuProduct,
} from "@menucito/shared";
import { Modal } from "@/components/Modal";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ManualProductSelection {
  variantId: string | null;
  addons: AddonSelection[];
  notes: string | null;
}

interface ManualProductDialogProps {
  product: PublicMenuProduct;
  addonGroups?: readonly PublicAddonGroup[];
  initialVariantId?: string | null;
  initialAddons?: readonly AddonSelection[];
  initialNotes?: string | null;
  initialQuantity?: number;
  onConfirm: (selection: ManualProductSelection, quantity: number) => void;
  onClose: () => void;
}

function groupSubtitle(group: PublicAddonGroup): string {
  if (group.required && group.minQty === group.maxQty) {
    return group.minQty === 1 ? "Elegí 1 opción" : `Elegí ${group.minQty} opciones`;
  }
  if (group.required) return `Elegí entre ${group.minQty} y ${group.maxQty}`;
  return group.maxQty === 1 ? "Elegí hasta 1 opción" : `Elegí hasta ${group.maxQty} opciones`;
}

/** Variant, addon groups & note picker for a product before adding it to a manual order or edit. */
export function ManualProductDialog({
  product,
  addonGroups = [],
  initialVariantId = null,
  initialAddons = [],
  initialNotes = null,
  initialQuantity = 1,
  onConfirm,
  onClose,
}: ManualProductDialogProps) {
  const variantsRef = useRef<HTMLFieldSetElement>(null);
  const groupRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const availableVariants = product.variants.filter((v) => v.available);
  const [variantId, setVariantId] = useState<string | null>(() => {
    if (initialVariantId && availableVariants.some((v) => v.id === initialVariantId)) return initialVariantId;
    return availableVariants.length === 1 ? availableVariants[0]!.id : null;
  });
  const [addonQtys, setAddonQtys] = useState<Record<string, number>>(() =>
    Object.fromEntries(initialAddons.map((a) => [a.addonId, a.quantity])),
  );
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(addonGroups.map((g) => [g.id, g.required || g.addons.some((a) => (initialAddons.find((s) => s.addonId === a.id)?.quantity ?? 0) > 0)])),
  );
  const [notes, setNotes] = useState(initialNotes ?? "");
  const [quantity, setQuantity] = useState(initialQuantity);
  const [highlightVariants, setHighlightVariants] = useState(false);
  const [highlightedGroup, setHighlightedGroup] = useState<{ id: string; message: string } | null>(null);

  const selections: AddonSelection[] = Object.entries(addonQtys)
    .filter(([, qty]) => qty > 0)
    .map(([addonId, qty]) => ({ addonId, quantity: qty }));

  const needsVariant = product.variants.length > 0;
  const missingVariant = needsVariant && !variantId;
  const addonValidation = validateAddonSelections(addonGroups, selections);
  const canSubmit = !missingVariant && addonValidation.ok;
  const totalCents = missingVariant ? null : lineTotalCents(product, variantId, quantity, selections, addonGroups);

  function setAddonQty(group: PublicAddonGroup, addonId: string, nextQty: number) {
    if (highlightedGroup?.id === group.id) setHighlightedGroup(null);
    setAddonQtys((current) => {
      const othersTotal = group.addons.reduce((sum, a) => sum + (a.id === addonId ? 0 : (current[a.id] ?? 0)), 0);
      const clamped = Math.max(0, Math.min(nextQty, group.maxQty - othersTotal));
      if (clamped === 0) {
        const copy = { ...current };
        delete copy[addonId];
        return copy;
      }
      return { ...current, [addonId]: clamped };
    });
  }

  function handleConfirm() {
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
    onConfirm({ variantId, addons: selections, notes: notes.trim() || null }, quantity);
  }

  return (
    <Modal title={product.name} onClose={onClose}>
      <div className="flex flex-col gap-4">
        {needsVariant && (
          <fieldset
            ref={variantsRef}
            className={cn(
              "flex flex-col gap-2 rounded-xl border p-3",
              highlightVariants ? "border-2 border-danger bg-danger/5" : "border-line",
            )}
          >
            <legend className={cn("px-1 text-xs font-bold", highlightVariants ? "text-danger" : "text-muted")}>
              Elegí una opción:
            </legend>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {product.variants.map((variant) => {
                const disabled = !variant.available;
                const checked = variantId === variant.id;
                return (
                  <li key={variant.id}>
                    <label
                      className={cn(
                        "flex min-h-11 items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm",
                        disabled
                          ? "cursor-not-allowed border-line bg-surface/50 text-muted opacity-60"
                          : checked
                            ? "cursor-pointer border-primary bg-primary-soft font-semibold text-ink"
                            : "cursor-pointer border-line bg-white text-ink hover:border-primary/40",
                      )}
                    >
                      <span className="flex items-center gap-2.5">
                        <input
                          type="radio"
                          name={`manual-variant-${product.id}`}
                          value={variant.id}
                          checked={checked}
                          disabled={disabled}
                          onChange={() => {
                            setVariantId(variant.id);
                            setHighlightVariants(false);
                          }}
                          className="size-4 accent-primary"
                        />
                        <span>{disabled ? `${variant.name} (Sin stock)` : variant.name}</span>
                      </span>
                      <span className="shrink-0 font-bold">{formatArs(variant.priceCents)}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        )}

        {addonGroups.length > 0 && (
          <div className="flex flex-col gap-2.5">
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
                  className={cn(
                    "overflow-hidden rounded-xl border",
                    isHighlighted ? "border-2 border-danger bg-danger/5" : "border-line bg-white",
                  )}
                >
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenGroups((prev) => ({ ...prev, [group.id]: !isOpen }))}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-left"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="text-sm font-bold text-ink">{group.title}</span>
                      <span className="text-xs text-muted">
                        {groupSubtitle(group)}
                        {group.required ? " · Obligatorio" : ""}
                      </span>
                    </span>
                    <span aria-hidden="true" className="text-sm text-muted">
                      {isOpen ? "▴" : "▾"}
                    </span>
                  </button>

                  {isHighlighted && (
                    <p role="alert" className="m-0 px-3 pb-2 text-xs font-bold text-danger">
                      {highlightedGroup.message}
                    </p>
                  )}

                  {isOpen && (
                    <ul className="m-0 flex list-none flex-col gap-2 border-t border-line px-3 py-2.5">
                      {group.addons.map((addon) => {
                        const qty = addonQtys[addon.id] ?? 0;
                        const soldOut = !addon.available;
                        const priceText = addon.priceCents > 0 ? `+${formatArs(addon.priceCents)}` : "Gratis";

                        // A single-choice group swaps the selection like a radio; otherwise a full group
                        // blocks new checks until something is unchecked.
                        const singleChoice = group.maxQty === 1;
                        if (Math.min(addon.maxQty, group.maxQty) === 1) {
                          const disabled = soldOut || (!singleChoice && qty === 0 && groupRemaining === 0);
                          return (
                            <li key={addon.id}>
                              <label
                                className={cn(
                                  "flex min-h-10 items-center justify-between gap-3 text-sm",
                                  disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
                                )}
                              >
                                <span className="flex items-center gap-2.5">
                                  <input
                                    type="checkbox"
                                    className="size-4 accent-primary"
                                    checked={qty > 0}
                                    disabled={disabled}
                                    onChange={(e) => {
                                      const checked = e.target.checked;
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
                                <span className="shrink-0 text-xs font-bold text-ink">{priceText}</span>
                              </label>
                            </li>
                          );
                        }

                        return (
                          <li
                            key={addon.id}
                            className={cn("flex items-center justify-between gap-3 text-sm", soldOut && "opacity-50")}
                          >
                            <span className="flex min-w-0 flex-col">
                              <span>{soldOut ? `${addon.name} (Sin stock)` : addon.name}</span>
                              <span className="text-xs text-muted">{priceText}</span>
                            </span>
                            <Stepper
                              label={addon.name}
                              value={qty}
                              min={0}
                              max={soldOut ? 0 : Math.min(addon.maxQty, qty + groupRemaining)}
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

        <label className="flex flex-col gap-1.5 text-xs font-bold text-muted">
          Nota (opcional)
          <textarea
            rows={2}
            maxLength={LINE_NOTES_MAX_LENGTH}
            placeholder="Ej: sin sal, bien cocida..."
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            className="box-border w-full resize-none rounded-xl border border-line bg-white p-2.5 text-sm font-normal text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
        </label>

        <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
          <span className="text-sm font-bold text-ink">Cantidad</span>
          <Stepper label="Cantidad" value={quantity} min={1} max={MAX_LINE_QUANTITY} onChange={setQuantity} />
        </div>

        <Button
          type="button"
          aria-disabled={!canSubmit || undefined}
          onClick={handleConfirm}
          className={cn("min-h-11 w-full text-sm font-bold", !canSubmit && "opacity-60")}
        >
          {totalCents !== null ? `Agregar · ${formatArs(totalCents)}` : "Agregar"}
        </Button>
      </div>
    </Modal>
  );
}

function Stepper({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <span className="flex shrink-0 items-center gap-2">
      <Button
        type="button"
        variant="outline"
        aria-label={`Quitar ${label}`}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
        className="size-10 min-h-10 p-0 text-lg"
      >
        −
      </Button>
      <span aria-live="polite" className="w-6 text-center text-sm font-bold text-ink">
        {value}
      </span>
      <Button
        type="button"
        variant="outline"
        aria-label={`Agregar ${label}`}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
        className="size-10 min-h-10 p-0 text-lg"
      >
        +
      </Button>
    </span>
  );
}
