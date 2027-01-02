import { useState } from "react";
import { planLimitsFor, type AddonGroup, type CategoryWithProducts } from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { Modal } from "@/components/Modal";
import { ProLock } from "@/components/ProLock";
import { AddonGroupEditorDialog } from "@/components/menu/AddonGroupEditorDialog";
import { OrderAddonGroupsDialog } from "@/components/menu/OrderAddonGroupsDialog";
import { Button } from "@/components/ui/button";
import { SkeletonList } from "@/components/ui/skeleton";
import {
  formatAddonGroupSummary,
  useAddonGroups,
  useDeleteAddonGroup,
  useDuplicateAddonGroup,
  useToggleAddonGroupVisible,
} from "@/lib/addon-groups";
import { ApiError } from "@/lib/restaurant";

interface AddonGroupsDialogProps {
  plan: string;
  canEdit: boolean;
  categories: readonly CategoryWithProducts[];
  onClose: () => void;
}

/** Modal "Adicionales" opened from Mi menú: lists addon groups with visibility toggle, edit, duplicate, delete and reorder. */
export function AddonGroupsDialog({ plan, canEdit, categories, onClose }: AddonGroupsDialogProps) {
  const isPro = planLimitsFor(plan).variantsAndAddons;
  const groupsQuery = useAddonGroups(isPro);
  const toggleVisible = useToggleAddonGroupVisible();
  const duplicate = useDuplicateAddonGroup();
  const remove = useDeleteAddonGroup();

  const [editing, setEditing] = useState<{ mode: "create" } | { mode: "edit"; group: AddonGroup } | null>(null);
  const [ordering, setOrdering] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isPro) {
    return (
      <Modal title="Adicionales" onClose={onClose}>
        <div className="flex flex-col gap-4">
          <ProLock
            title="Grupos de adicionales"
            description="Ofrecé bebidas, dips, combos o extras en tus productos, con selección obligatoria u opcional."
          />
          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={onClose} className="px-5">
              Cerrar
            </Button>
          </div>
        </div>
      </Modal>
    );
  }

  const groups = groupsQuery.data ?? [];

  async function handleDuplicate(group: AddonGroup) {
    setError(null);
    try {
      await duplicate.mutateAsync(group.id);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "No pudimos duplicar el grupo.");
    }
  }

  async function handleDelete(group: AddonGroup) {
    if (!window.confirm(`¿Eliminar el grupo «${group.title}»? Se quita de todos los productos asignados.`)) return;
    setError(null);
    try {
      await remove.mutateAsync(group.id);
    } catch {
      setError("No pudimos eliminar el grupo.");
    }
  }

  return (
    <>
      <Modal title="Adicionales" onClose={onClose} size="lg">
        <div className="flex flex-col gap-4">
          {canEdit && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {groups.length > 1 && (
                <Button type="button" variant="outline" onClick={() => setOrdering(true)} className="px-5">
                  Ordenar
                </Button>
              )}
              <Button type="button" onClick={() => setEditing({ mode: "create" })} className="px-5">
                Crear
              </Button>
            </div>
          )}

          {error && <Notice tone="error">{error}</Notice>}

          {groupsQuery.isPending ? (
            <SkeletonList label="Cargando grupos" />
          ) : groupsQuery.isError ? (
            <Notice tone="error">No pudimos cargar los grupos de adicionales.</Notice>
          ) : groups.length === 0 ? (
            <p className="m-0 rounded-xl border border-dashed border-line p-5 text-center text-sm text-muted">
              Todavía no creaste grupos de adicionales. Creá uno para ofrecer extras, dips o bebidas en tus productos.
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line p-0">
              {groups.map((group) => (
                <li key={group.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <label className="flex cursor-pointer items-center" title={group.visible ? "Visible" : "Oculto"}>
                      <input
                        type="checkbox"
                        className="m-0 size-4 accent-primary"
                        aria-label={`Visible: ${group.title}`}
                        disabled={!canEdit || toggleVisible.isPending}
                        checked={group.visible}
                        onChange={(e) => toggleVisible.mutate({ id: group.id, visible: e.target.checked })}
                      />
                    </label>
                    <div className="flex min-w-0 flex-col">
                      <span className="flex items-center gap-2 text-sm font-bold text-ink">
                        <span className="truncate">{group.title}</span>
                        {group.required && (
                          <span className="shrink-0 rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-bold text-primary">
                            Obligatorio
                          </span>
                        )}
                      </span>
                      <span className="text-xs text-muted">{formatAddonGroupSummary(group)}</span>
                    </div>
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        className="min-h-9 px-2.5 text-xs font-bold"
                        onClick={() => setEditing({ mode: "edit", group })}
                      >
                        Editar
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        className="min-h-9 px-2.5 text-xs font-bold"
                        disabled={duplicate.isPending}
                        loading={duplicate.isPending && duplicate.variables === group.id}
                        onClick={() => handleDuplicate(group)}
                      >
                        Duplicar
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        className="min-h-9 px-2.5 text-xs font-bold text-danger hover:bg-danger/10"
                        disabled={remove.isPending}
                        loading={remove.isPending && remove.variables === group.id}
                        onClick={() => handleDelete(group)}
                      >
                        Eliminar
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="flex justify-end border-t border-line pt-3">
            <Button type="button" variant="outline" onClick={onClose} className="px-5">
              Cerrar
            </Button>
          </div>
        </div>
      </Modal>

      {editing && (
        <AddonGroupEditorDialog
          group={editing.mode === "edit" ? editing.group : null}
          categories={categories}
          onClose={() => setEditing(null)}
        />
      )}

      {ordering && <OrderAddonGroupsDialog groups={groups} onClose={() => setOrdering(false)} />}
    </>
  );
}
