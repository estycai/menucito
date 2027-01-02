import { useId, useState } from "react";
import { toast } from "sonner";
import type { CategoryWithProducts, MenuCopyCounts, TransferTarget } from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { Modal } from "@/components/Modal";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SkeletonList } from "@/components/ui/skeleton";
import {
  formatTargetMenuSummary,
  formatTransferFooterSummary,
  useExportMenu,
  useImportMenu,
  useTransferTargets,
} from "@/lib/catalog";
import { ApiError } from "@/lib/restaurant";
import { cn } from "@/lib/utils";

export type MenuTransferMode = "import" | "export";

interface MenuTransferDialogProps {
  initialMode: MenuTransferMode;
  activeCategories: readonly CategoryWithProducts[];
  onClose: () => void;
}

const selectClass =
  "box-border h-12 w-full min-w-0 rounded-xl border border-line bg-white px-3 text-base text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:cursor-not-allowed disabled:bg-bg disabled:text-muted";

function summarizeCounts(counts: MenuCopyCounts): string {
  const parts: string[] = [];
  if (counts.productsCreated > 0) {
    parts.push(counts.productsCreated === 1 ? "1 producto nuevo" : `${counts.productsCreated} productos nuevos`);
  }
  if (counts.productsUpdated > 0) {
    parts.push(counts.productsUpdated === 1 ? "1 actualizado" : `${counts.productsUpdated} actualizados`);
  }
  if (parts.length === 0) {
    return counts.categoriesCreated > 0
      ? counts.categoriesCreated === 1
        ? "1 categoría nueva"
        : `${counts.categoriesCreated} categorías nuevas`
      : "sin cambios";
  }
  return parts.join(", ");
}

/**
 * Two-tab modal ("Importar de otro local" / "Exportar a otro local") to copy selected categories
 * one way between accessible locales of the account (spec 20b, stories 5-10).
 */
export function MenuTransferDialog({ initialMode, activeCategories, onClose }: MenuTransferDialogProps) {
  const [mode, setMode] = useState<MenuTransferMode>(initialMode);
  const sourceSelectId = useId();
  const targetsQuery = useTransferTargets(undefined, true);
  const importMenu = useImportMenu();
  const exportMenu = useExportMenu();

  const targets = targetsQuery.data?.targets ?? [];
  const selectableTargets = targets.filter((target) => target.status !== "paused");

  // Import state: source locale + per-source unchecked category ids (so all categories default to checked).
  const [pickedSourceId, setPickedSourceId] = useState<string>("");
  const [importUnchecked, setImportUnchecked] = useState<Record<string, string[]>>({});

  // Export state: target locale ids (pre-selected when there is only 1 sibling locale) + active category ids.
  const [pickedTargetIds, setPickedTargetIds] = useState<string[] | null>(null);
  const [exportCategoryIds, setExportCategoryIds] = useState<string[]>(() => activeCategories.map((c) => c.id));

  const [onConflict, setOnConflict] = useState<"skip" | "update">("skip");
  const [error, setError] = useState<string | null>(null);

  const effectiveSource: TransferTarget | null =
    selectableTargets.find((t) => t.id === pickedSourceId) ?? selectableTargets[0] ?? null;

  const sourceCategories = effectiveSource?.categories ?? [];
  const uncheckedForSource = effectiveSource ? (importUnchecked[effectiveSource.id] ?? []) : [];
  const selectedImportCategoryIds = sourceCategories
    .map((category) => category.id)
    .filter((id) => !uncheckedForSource.includes(id));

  const effectiveTargetIds = (
    pickedTargetIds ?? (selectableTargets.length === 1 ? [selectableTargets[0]!.id] : [])
  ).filter((id) => selectableTargets.some((target) => target.id === id));

  const selectedExportTargets = selectableTargets.filter((target) => effectiveTargetIds.includes(target.id));

  const isBusy = importMenu.isPending || exportMenu.isPending;

  function switchMode(next: MenuTransferMode) {
    setMode(next);
    setError(null);
  }

  function toggleImportCategory(sourceId: string, categoryId: string, checked: boolean) {
    setError(null);
    setImportUnchecked((prev) => {
      const current = prev[sourceId] ?? [];
      const next = checked ? current.filter((id) => id !== categoryId) : [...current, categoryId];
      return { ...prev, [sourceId]: next };
    });
  }

  function setAllImportCategories(sourceId: string, allIds: readonly string[], checked: boolean) {
    setError(null);
    setImportUnchecked((prev) => ({ ...prev, [sourceId]: checked ? [] : [...allIds] }));
  }

  function toggleExportTarget(targetId: string, checked: boolean) {
    setError(null);
    const current = effectiveTargetIds;
    setPickedTargetIds(checked ? (current.includes(targetId) ? current : [...current, targetId]) : current.filter((id) => id !== targetId));
  }

  function toggleExportCategory(categoryId: string, checked: boolean) {
    setError(null);
    setExportCategoryIds((prev) =>
      checked ? (prev.includes(categoryId) ? prev : [...prev, categoryId]) : prev.filter((id) => id !== categoryId),
    );
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (mode === "import") {
      if (!effectiveSource) {
        setError("Elegí el local de origen.");
        return;
      }
      if (selectedImportCategoryIds.length === 0) {
        setError("Elegí al menos una categoría para importar.");
        return;
      }
      try {
        const counts = await importMenu.mutateAsync({
          fromRestaurantId: effectiveSource.id,
          categoryIds: selectedImportCategoryIds,
          onConflict,
        });
        toast.success(`Importamos el menú desde ${effectiveSource.name} (${summarizeCounts(counts)}).`);
        onClose();
      } catch (cause) {
        setError(
          cause instanceof ApiError
            ? cause.message
            : "No pudimos importar el menú. Probá de nuevo.",
        );
      }
      return;
    }

    if (effectiveTargetIds.length === 0) {
      setError("Elegí al menos un local de destino.");
      return;
    }
    if (exportCategoryIds.length === 0) {
      setError("Elegí al menos una categoría para exportar.");
      return;
    }

    try {
      const { results } = await exportMenu.mutateAsync({
        toRestaurantIds: effectiveTargetIds,
        categoryIds: exportCategoryIds,
        onConflict,
      });
      toast.success(
        results.length === 1
          ? `Exportamos el menú a ${results[0]!.name} (${summarizeCounts(results[0]!)}).`
          : `Exportamos el menú a ${results.length} locales.`,
      );
      onClose();
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause.message
          : "No pudimos exportar el menú. Probá de nuevo.",
      );
    }
  }

  const footerSummary =
    mode === "import"
      ? formatTransferFooterSummary(
          "import",
          selectedImportCategoryIds.length,
          effectiveSource ? [effectiveSource.name] : [],
        )
      : formatTransferFooterSummary(
          "export",
          exportCategoryIds.length,
          selectedExportTargets.map((target) => target.name),
        );

  const canSubmit =
    !isBusy &&
    !targetsQuery.isPending &&
    (mode === "import"
      ? Boolean(effectiveSource) && selectedImportCategoryIds.length > 0
      : effectiveTargetIds.length > 0 && exportCategoryIds.length > 0);

  return (
    <Modal title="Importar / Exportar menú" onClose={onClose}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div role="tablist" aria-label="Modo de copia" className="grid grid-cols-2 gap-1 rounded-xl bg-tab p-1">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "import"}
            onClick={() => switchMode("import")}
            className={cn(
              "min-h-10 cursor-pointer rounded-lg px-3 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-primary",
              mode === "import" ? "bg-white text-ink shadow-xs" : "text-muted hover:text-ink",
            )}
          >
            Importar de otro local
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "export"}
            onClick={() => switchMode("export")}
            className={cn(
              "min-h-10 cursor-pointer rounded-lg px-3 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-primary",
              mode === "export" ? "bg-white text-ink shadow-xs" : "text-muted hover:text-ink",
            )}
          >
            Exportar a otro local
          </button>
        </div>

        {targetsQuery.isPending ? (
          <SkeletonList label="Cargando tus locales" />
        ) : targetsQuery.isError ? (
          <Notice tone="error">No pudimos cargar los locales disponibles. Cerrá y probá de nuevo.</Notice>
        ) : selectableTargets.length === 0 ? (
          <Notice tone="info">No tenés otros locales activos disponibles para copiar el menú.</Notice>
        ) : mode === "import" ? (
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={sourceSelectId}>Traer desde</Label>
              <select
                id={sourceSelectId}
                value={effectiveSource?.id ?? ""}
                onChange={(event) => {
                  setError(null);
                  setPickedSourceId(event.target.value);
                }}
                className={selectClass}
              >
                {targets.map((target) => (
                  <option key={target.id} value={target.id} disabled={target.status === "paused"}>
                    {target.status === "paused" ? `${target.name} (Pausado)` : target.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-ink">Categorías a importar</span>
                {effectiveSource && sourceCategories.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setAllImportCategories(
                        effectiveSource.id,
                        sourceCategories.map((c) => c.id),
                        selectedImportCategoryIds.length < sourceCategories.length,
                      )
                    }
                    className="cursor-pointer border-0 bg-transparent p-0 text-xs font-bold text-link hover:underline"
                  >
                    {selectedImportCategoryIds.length < sourceCategories.length ? "Marcar todas" : "Desmarcar todas"}
                  </button>
                )}
              </div>

              {sourceCategories.length === 0 ? (
                <p className="m-0 rounded-xl border border-line bg-bg/40 px-3.5 py-3 text-sm text-muted">
                  Este local todavía no tiene categorías cargadas.
                </p>
              ) : (
                <div className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-xl border border-line bg-bg/40 p-2">
                  {sourceCategories.map((category) => {
                    const checked = selectedImportCategoryIds.includes(category.id);
                    return (
                      <label
                        key={category.id}
                        className="flex min-h-10 cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 text-sm hover:bg-white"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(event) =>
                              effectiveSource && toggleImportCategory(effectiveSource.id, category.id, event.target.checked)
                            }
                            className="m-0 size-4 shrink-0 accent-primary"
                          />
                          <span className="truncate font-medium text-ink">{category.name}</span>
                        </span>
                        <span className="shrink-0 text-xs text-muted">
                          {category.productCount === 1 ? "1 producto" : `${category.productCount} productos`}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col gap-2">
              <span className="text-sm font-bold text-ink">Llevar a</span>
              <div className="flex max-h-48 flex-col divide-y divide-line-soft overflow-y-auto rounded-xl border border-line bg-white">
                {targets.map((target) => {
                  const paused = target.status === "paused";
                  const checked = !paused && effectiveTargetIds.includes(target.id);
                  return (
                    <label
                      key={target.id}
                      className={cn(
                        "flex min-h-12 items-center gap-3 px-3 py-2.5",
                        paused ? "cursor-not-allowed bg-bg/50 opacity-70" : "cursor-pointer hover:bg-bg/40",
                      )}
                    >
                      <input
                        type="checkbox"
                        disabled={paused}
                        checked={checked}
                        onChange={(event) => toggleExportTarget(target.id, event.target.checked)}
                        className="m-0 size-4 shrink-0 accent-primary"
                      />
                      <RestaurantAvatar name={target.name} logoUrl={target.logoUrl} size="sm" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-bold text-ink">{target.name}</span>
                          {paused && <Badge tone="warning">Pausado</Badge>}
                        </span>
                        <span className="truncate text-xs text-muted">
                          {paused ? "Local pausado" : formatTargetMenuSummary(target.categories)}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-ink">Categorías a exportar</span>
                {activeCategories.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setExportCategoryIds(
                        exportCategoryIds.length < activeCategories.length ? activeCategories.map((c) => c.id) : [],
                      );
                    }}
                    className="cursor-pointer border-0 bg-transparent p-0 text-xs font-bold text-link hover:underline"
                  >
                    {exportCategoryIds.length < activeCategories.length ? "Marcar todas" : "Desmarcar todas"}
                  </button>
                )}
              </div>

              {activeCategories.length === 0 ? (
                <p className="m-0 rounded-xl border border-line bg-bg/40 px-3.5 py-3 text-sm text-muted">
                  Todavía no tenés categorías en este local para exportar.
                </p>
              ) : (
                <div className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded-xl border border-line bg-bg/40 p-2">
                  {activeCategories.map((category) => {
                    const checked = exportCategoryIds.includes(category.id);
                    return (
                      <label
                        key={category.id}
                        className="flex min-h-10 cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 text-sm hover:bg-white"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(event) => toggleExportCategory(category.id, event.target.checked)}
                            className="m-0 size-4 shrink-0 accent-primary"
                          />
                          <span className="truncate font-medium text-ink">{category.name}</span>
                        </span>
                        <span className="shrink-0 text-xs text-muted">
                          {category.products.length === 1 ? "1 producto" : `${category.products.length} productos`}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        {selectableTargets.length > 0 && (
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="mb-1.5 text-sm font-bold text-ink">Si un producto ya existe en el destino</legend>
            <label
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm transition-colors",
                onConflict === "skip" ? "border-primary bg-primary-soft/40" : "border-line bg-white hover:bg-bg/40",
              )}
            >
              <input
                type="radio"
                name="menu-transfer-conflict"
                value="skip"
                checked={onConflict === "skip"}
                onChange={() => setOnConflict("skip")}
                className="mt-0.5 size-4 shrink-0 accent-primary"
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-bold text-ink">Dejarlo como está</span>
                <span className="text-xs text-muted">Solo se agregan las categorías y productos que faltan.</span>
              </span>
            </label>
            <label
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm transition-colors",
                onConflict === "update" ? "border-primary bg-primary-soft/40" : "border-line bg-white hover:bg-bg/40",
              )}
            >
              <input
                type="radio"
                name="menu-transfer-conflict"
                value="update"
                checked={onConflict === "update"}
                onChange={() => setOnConflict("update")}
                className="mt-0.5 size-4 shrink-0 accent-primary"
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-bold text-ink">Actualizarlo</span>
                <span className="text-xs text-muted">
                  Pisa precio, descripción, foto y variantes. No cambia agotado ni el orden.
                </span>
              </span>
            </label>
          </fieldset>
        )}

        {error && <Notice tone="error">{error}</Notice>}

        <div className="flex flex-col gap-3 border-t border-line pt-3 sm:flex-row sm:items-center sm:justify-between">
          <span className="min-w-0 truncate text-xs font-medium text-muted">{footerSummary}</span>
          <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" disabled={isBusy} onClick={onClose} className="px-5">
              Cancelar
            </Button>
            <Button type="submit" disabled={!canSubmit} loading={isBusy} className="min-h-12 rounded-xl px-6 text-[15px]">
              {isBusy
                ? mode === "import"
                  ? "Importando…"
                  : "Exportando…"
                : mode === "import"
                  ? "Importar menú"
                  : "Exportar menú"}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
