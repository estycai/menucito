import { useState } from "react";
import {
  ADDONS_MAX_PER_GROUP,
  ADDONS_MESSAGES,
  ADDON_GROUP_TITLE_MAX_LENGTH,
  ADDON_MAX_QTY_MAX,
  ADDON_MAX_QTY_MIN,
  ADDON_NAME_MAX_LENGTH,
  addonNameKey,
  computeMargin,
  formatArs,
  formatMarginPercent,
  parseArsPrice,
  type Addon,
  type AddonGroup,
  type AddonInput,
  type CategoryWithProducts,
  type MarginLevel,
} from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { FormField } from "@/components/FormField";
import { Modal } from "@/components/Modal";
import { Button } from "@/components/ui/button";
import { useCreateAddonGroup, useUpdateAddonGroup } from "@/lib/addon-groups";
import { ApiError } from "@/lib/restaurant";
import { cn } from "@/lib/utils";

const MARGIN_BADGE_CLASSES: Record<MarginLevel, string> = {
  low: "bg-danger/10 text-danger",
  medium: "bg-amber-100 text-amber-800",
  optimal: "bg-emerald-100 text-emerald-800",
};

interface DraftAddon {
  key: string;
  id?: string;
  name: string;
  price: string;
  cost: string;
  maxQty: string;
  visible: boolean;
  available: boolean;
}

interface AddonRowErrors {
  name?: string;
  price?: string;
  cost?: string;
  maxQty?: string;
}

function addonToDraft(addon: Addon): DraftAddon {
  return {
    key: addon.id,
    id: addon.id,
    name: addon.name,
    price: formatArs(addon.priceCents),
    cost: addon.costCents !== null ? formatArs(addon.costCents) : "",
    maxQty: String(addon.maxQty),
    visible: addon.visible,
    available: addon.available,
  };
}

function emptyDraftAddon(): DraftAddon {
  return {
    key: crypto.randomUUID(),
    name: "",
    price: "$0",
    cost: "",
    maxQty: "1",
    visible: true,
    available: true,
  };
}

interface AddonGroupEditorDialogProps {
  group: AddonGroup | null;
  categories: readonly CategoryWithProducts[];
  onClose: () => void;
}

export function AddonGroupEditorDialog({ group, categories, onClose }: AddonGroupEditorDialogProps) {
  const createGroup = useCreateAddonGroup();
  const updateGroup = useUpdateAddonGroup();

  const [required, setRequired] = useState(group?.required ?? false);
  const [title, setTitle] = useState(group?.title ?? "");
  const [minQty, setMinQty] = useState(String(group?.required ? group.minQty : 1));
  const [maxQty, setMaxQty] = useState(String(group?.maxQty ?? 1));
  const [visible] = useState(group?.visible ?? true);
  const [addons, setAddons] = useState<DraftAddon[]>(() =>
    group ? group.addons.map(addonToDraft) : [emptyDraftAddon()],
  );
  const [selectedProducts, setSelectedProducts] = useState<Set<string>>(() => new Set(group?.productIds ?? []));

  const [fieldErrors, setFieldErrors] = useState<{ title?: string; minQty?: string; maxQty?: string }>({});
  const [rowErrors, setRowErrors] = useState<Record<string, AddonRowErrors>>({});
  const [error, setError] = useState<string | null>(null);

  function updateRow(key: string, patch: Partial<DraftAddon>) {
    setAddons((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function removeRow(key: string) {
    setAddons((prev) => prev.filter((row) => row.key !== key));
  }

  function sortAZ() {
    setAddons((prev) => [...prev].sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" })));
  }

  function toggleProduct(id: string) {
    setSelectedProducts((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleCategory(category: CategoryWithProducts) {
    const ids = category.products.map((p) => p.id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedProducts.has(id));
    setSelectedProducts((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  async function handleSave() {
    setError(null);
    const nextFieldErrors: { title?: string; minQty?: string; maxQty?: string } = {};
    const nextRowErrors: Record<string, AddonRowErrors> = {};

    const cleanTitle = title.trim();
    if (!cleanTitle) nextFieldErrors.title = ADDONS_MESSAGES.groupTitleRequired;
    else if (cleanTitle.length > ADDON_GROUP_TITLE_MAX_LENGTH) nextFieldErrors.title = ADDONS_MESSAGES.groupTitleTooLong;

    const parsedMax = Number(maxQty);
    if (!Number.isInteger(parsedMax) || parsedMax < 1) nextFieldErrors.maxQty = ADDONS_MESSAGES.maxQtyInvalid;

    const parsedMin = required ? Number(minQty) : 0;
    if (required) {
      if (!Number.isInteger(parsedMin) || parsedMin < 1) nextFieldErrors.minQty = ADDONS_MESSAGES.minQtyInvalid;
      else if (Number.isInteger(parsedMax) && parsedMin > parsedMax) nextFieldErrors.minQty = ADDONS_MESSAGES.minAboveMax;
    }

    const seen = new Set<string>();
    const parsedAddons: AddonInput[] = [];
    let visibleMaxSum = 0;

    for (const row of addons) {
      const rErr: AddonRowErrors = {};
      const name = row.name.trim();
      if (!name) rErr.name = ADDONS_MESSAGES.addonNameRequired;
      else if (name.length > ADDON_NAME_MAX_LENGTH) rErr.name = ADDONS_MESSAGES.addonNameTooLong;
      else {
        const k = addonNameKey(name);
        if (seen.has(k)) rErr.name = ADDONS_MESSAGES.addonNameTaken;
        seen.add(k);
      }

      const priceCents = parseArsPrice(row.price);
      if (priceCents === null) rErr.price = ADDONS_MESSAGES.addonPriceInvalid;

      let costCents: number | null = null;
      if (row.cost.trim() !== "") {
        const c = parseArsPrice(row.cost);
        if (c === null) rErr.cost = ADDONS_MESSAGES.addonCostInvalid;
        else costCents = c;
      }

      const mQty = Number(row.maxQty);
      if (!Number.isInteger(mQty) || mQty < ADDON_MAX_QTY_MIN || mQty > ADDON_MAX_QTY_MAX) {
        rErr.maxQty = ADDONS_MESSAGES.addonMaxQtyInvalid;
      }

      if (Object.keys(rErr).length > 0) {
        nextRowErrors[row.key] = rErr;
      } else {
        if (row.visible) visibleMaxSum += mQty;
        parsedAddons.push({
          ...(row.id ? { id: row.id } : {}),
          name,
          priceCents: priceCents!,
          costCents,
          maxQty: mQty,
          visible: row.visible,
          available: row.available,
        });
      }
    }

    if (visibleMaxSum > 0 && Number.isInteger(parsedMax) && parsedMax > visibleMaxSum) {
      nextFieldErrors.maxQty = ADDONS_MESSAGES.maxAboveAddonsSum;
    }

    setFieldErrors(nextFieldErrors);
    setRowErrors(nextRowErrors);
    if (Object.keys(nextFieldErrors).length > 0 || Object.keys(nextRowErrors).length > 0) return;

    const payload = {
      title: cleanTitle,
      required,
      minQty: parsedMin,
      maxQty: parsedMax,
      visible,
      addons: parsedAddons,
      productIds: [...selectedProducts],
    };

    try {
      if (group) await updateGroup.mutateAsync({ id: group.id, ...payload });
      else await createGroup.mutateAsync(payload);
      onClose();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "ADDON_GROUP_TITLE_TAKEN") {
        setFieldErrors({ title: ADDONS_MESSAGES.groupTitleTaken });
      } else if (cause instanceof ApiError && cause.message) {
        setError(cause.message);
      } else {
        setError("No pudimos guardar el grupo de adicionales. Probá de nuevo.");
      }
    }
  }

  const busy = createGroup.isPending || updateGroup.isPending;

  return (
    <Modal title={group ? "Editar grupo de adicionales" : "Nuevo grupo de adicionales"} onClose={onClose} size="lg">
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-3">
          <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm font-bold text-ink">
            <input
              type="checkbox"
              className="m-0 size-4 accent-primary"
              checked={required}
              onChange={(e) => {
                const next = e.target.checked;
                setRequired(next);
                if (next && Number(minQty) < 1) setMinQty("1");
              }}
            />
            Selección obligatoria
          </label>

          <FormField
            label="Título del grupo"
            autoComplete="off"
            placeholder="Ej: AGREGÁ DIP, ELEGÍ TU BEBIDA"
            value={title}
            error={fieldErrors.title}
            onChange={(e) => setTitle(e.target.value)}
          />

          <div className="grid grid-cols-2 gap-3">
            <FormField
              label="Selección mínima"
              type="number"
              min={required ? 1 : 0}
              disabled={!required}
              value={required ? minQty : "0"}
              error={fieldErrors.minQty}
              onChange={(e) => setMinQty(e.target.value)}
            />
            <FormField
              label="Selección máxima"
              type="number"
              min={1}
              value={maxQty}
              error={fieldErrors.maxQty}
              onChange={(e) => setMaxQty(e.target.value)}
            />
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-line pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="m-0 text-sm font-extrabold text-ink">Listado de Adicionales</h3>
            {addons.length > 1 && (
              <Button type="button" variant="outline" className="min-h-9 px-3 text-xs font-bold" onClick={sortAZ}>
                Ordenar A-Z
              </Button>
            )}
          </div>

          <div className="flex flex-col gap-3">
            {addons.map((row, idx) => {
              const rErr = rowErrors[row.key] ?? {};
              const priceCents = parseArsPrice(row.price);
              const costCents = row.cost.trim() === "" ? null : parseArsPrice(row.cost);
              const margin = priceCents !== null && priceCents > 0 ? computeMargin(priceCents, costCents) : null;

              return (
                <div key={row.key} className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface/40 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-muted uppercase">Adicional {idx + 1}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      className="min-h-8 px-2 text-xs font-bold text-danger hover:bg-danger/10"
                      onClick={() => removeRow(row.key)}
                    >
                      Eliminar
                    </Button>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <FormField
                      label="Nombre"
                      autoComplete="off"
                      placeholder="Ej: Cheddar, Coca-Cola"
                      value={row.name}
                      error={rErr.name}
                      onChange={(e) => updateRow(row.key, { name: e.target.value })}
                    />
                    <FormField
                      label="Selección máx."
                      type="number"
                      min={ADDON_MAX_QTY_MIN}
                      max={ADDON_MAX_QTY_MAX}
                      value={row.maxQty}
                      error={rErr.maxQty}
                      onChange={(e) => updateRow(row.key, { maxQty: e.target.value })}
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <FormField
                      label="Precio venta"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="$ 0"
                      value={row.price}
                      error={rErr.price}
                      onChange={(e) => updateRow(row.key, { price: e.target.value })}
                    />
                    <FormField
                      label="Precio costo (opcional)"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="$ 0"
                      value={row.cost}
                      error={rErr.cost}
                      onChange={(e) => updateRow(row.key, { cost: e.target.value })}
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

                  <div className="flex flex-wrap gap-4">
                    <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
                      <input
                        type="checkbox"
                        className="m-0 size-4 accent-primary"
                        checked={row.visible}
                        onChange={(e) => updateRow(row.key, { visible: e.target.checked })}
                      />
                      Visible
                    </label>
                    <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
                      <input
                        type="checkbox"
                        className="m-0 size-4 accent-primary"
                        checked={!row.available}
                        onChange={(e) => updateRow(row.key, { available: !e.target.checked })}
                      />
                      Agotado
                    </label>
                  </div>
                </div>
              );
            })}
          </div>

          <div>
            <Button
              type="button"
              variant="outline"
              disabled={addons.length >= ADDONS_MAX_PER_GROUP}
              onClick={() => setAddons((prev) => [...prev, emptyDraftAddon()])}
              className="min-h-10 w-full text-sm font-bold"
            >
              + Agregar nuevo adicional
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-2.5 border-t border-line pt-4">
          <h3 className="m-0 text-sm font-extrabold text-ink">
            Disponible en productos ({selectedProducts.size})
          </h3>
          {categories.every((c) => c.products.length === 0) ? (
            <p className="m-0 text-sm text-muted">Todavía no tenés productos cargados.</p>
          ) : (
            <div className="flex max-h-56 flex-col gap-3 overflow-y-auto rounded-xl border border-line p-3">
              {categories
                .filter((c) => c.products.length > 0)
                .map((category) => {
                  const allSelected = category.products.every((p) => selectedProducts.has(p.id));
                  return (
                    <div key={category.id} className="flex flex-col gap-1.5">
                      <label className="flex cursor-pointer items-center gap-2 text-xs font-extrabold tracking-wide text-muted uppercase">
                        <input
                          type="checkbox"
                          className="m-0 size-4 accent-primary"
                          checked={allSelected}
                          onChange={() => toggleCategory(category)}
                        />
                        Seleccionar todos: {category.name}
                      </label>
                      <div className="grid grid-cols-1 gap-1 pl-6 sm:grid-cols-2">
                        {category.products.map((product) => (
                          <label key={product.id} className="flex cursor-pointer items-center gap-2 text-sm text-ink">
                            <input
                              type="checkbox"
                              className="m-0 size-4 accent-primary"
                              checked={selectedProducts.has(product.id)}
                              onChange={() => toggleProduct(product.id)}
                            />
                            <span className="truncate">{product.name}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
        </div>

        {error && <Notice tone="error">{error}</Notice>}

        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose} className="px-5">
            Cancelar
          </Button>
          <Button type="button" disabled={busy} loading={busy} onClick={handleSave} className="px-5">
            {busy ? "Guardando…" : "Guardar"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
