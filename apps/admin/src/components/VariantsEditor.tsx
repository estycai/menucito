import {
  VARIANTS_MAX_PER_PRODUCT,
  computeMargin,
  formatMarginPercent,
  parseArsPrice,
  type MarginLevel,
} from "@menucito/shared";
import { FormField } from "@/components/FormField";
import { Button } from "@/components/ui/button";
import { emptyDraftVariant, type DraftVariant, type VariantFieldErrors } from "@/lib/variant-form";
import { cn } from "@/lib/utils";

const MARGIN_BADGE_CLASSES: Record<MarginLevel, string> = {
  low: "bg-danger/10 text-danger",
  medium: "bg-amber-100 text-amber-800",
  optimal: "bg-emerald-100 text-emerald-800",
};

interface VariantsEditorProps {
  draft: DraftVariant[];
  errors: Record<string, VariantFieldErrors>;
  onChange: (next: DraftVariant[]) => void;
}

/**
 * Editable list of product variants (Pro). Each variant has name, sale price, optional cost,
 * live margin chip, Visible and Agotado checks, and delete button.
 */
export function VariantsEditor({ draft, errors, onChange }: VariantsEditorProps) {
  function updateRow(key: string, patch: Partial<DraftVariant>) {
    onChange(draft.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function removeRow(key: string) {
    onChange(draft.filter((row) => row.key !== key));
  }

  function addRow() {
    if (draft.length >= VARIANTS_MAX_PER_PRODUCT) return;
    onChange([...draft, emptyDraftVariant()]);
  }

  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-2xl border border-line bg-white p-4 sm:p-6">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 font-display text-xl font-extrabold">Variantes del producto</h2>
        <p className="m-0 text-sm text-muted">
          Usá variantes cuando un producto se vende en distintas opciones (ej. Simple, Doble, Triple) con su propio precio.
        </p>
      </div>

      {draft.length > 0 && (
        <div className="flex flex-col gap-3">
          {draft.map((row, index) => {
            const rowErr = errors[row.key] ?? {};
            const priceCents = parseArsPrice(row.price);
            const costCents = row.cost.trim() === "" ? null : parseArsPrice(row.cost);
            const margin = priceCents !== null && priceCents > 0 ? computeMargin(priceCents, costCents) : null;

            return (
              <div
                key={row.key}
                className="flex flex-col gap-3 rounded-xl border border-line bg-surface/40 p-3.5 sm:p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wide text-muted">Variante {index + 1}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-9 px-2.5 text-xs font-bold text-danger hover:bg-danger/10"
                    onClick={() => removeRow(row.key)}
                  >
                    Eliminar
                  </Button>
                </div>

                <FormField
                  label="Nombre de variante"
                  autoComplete="off"
                  placeholder="Ej: Simple, Doble, Triple"
                  value={row.name}
                  error={rowErr.name}
                  onChange={(event) => updateRow(row.key, { name: event.target.value })}
                />

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormField
                    label="Precio venta"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="$ 10.000"
                    value={row.price}
                    error={rowErr.price}
                    onChange={(event) => updateRow(row.key, { price: event.target.value })}
                  />
                  <FormField
                    label="Precio costo (opcional)"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="$ 3.000"
                    value={row.cost}
                    error={rowErr.cost}
                    onChange={(event) => updateRow(row.key, { cost: event.target.value })}
                  />
                </div>

                {margin && (
                  <div>
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold",
                        MARGIN_BADGE_CLASSES[margin.level],
                      )}
                    >
                      {formatMarginPercent(margin.percent)} {margin.label}
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap gap-5 pt-1">
                  <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
                    <input
                      type="checkbox"
                      className="m-0 size-4 accent-primary"
                      checked={row.visible}
                      onChange={(event) => updateRow(row.key, { visible: event.target.checked })}
                    />
                    Visible
                  </label>
                  <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
                    <input
                      type="checkbox"
                      className="m-0 size-4 accent-primary"
                      checked={!row.available}
                      onChange={(event) => updateRow(row.key, { available: !event.target.checked })}
                    />
                    Agotado
                  </label>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div>
        <Button
          type="button"
          variant="outline"
          disabled={draft.length >= VARIANTS_MAX_PER_PRODUCT}
          onClick={addRow}
          className="min-h-11 w-full text-sm font-bold"
        >
          + Agregar nueva variante
        </Button>
      </div>
    </section>
  );
}
