import { useState } from "react";
import type { AddonGroup } from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { Modal } from "@/components/Modal";
import { ReorderButtons } from "@/components/ReorderButtons";
import { Button } from "@/components/ui/button";
import { formatAddonGroupSummary, useReorderAddonGroups } from "@/lib/addon-groups";
import { moveId } from "@/lib/order";

interface OrderAddonGroupsDialogProps {
  groups: readonly AddonGroup[];
  onClose: () => void;
}

/**
 * Reorders addon groups in two separate blocks: Obligatorios first, Opcionales second.
 * Supports arrow buttons and native drag-and-drop within each block.
 */
export function OrderAddonGroupsDialog({ groups, onClose }: OrderAddonGroupsDialogProps) {
  const [requiredIds, setRequiredIds] = useState<string[]>(() => groups.filter((g) => g.required).map((g) => g.id));
  const [optionalIds, setOptionalIds] = useState<string[]>(() => groups.filter((g) => !g.required).map((g) => g.id));
  const [dragged, setDragged] = useState<{ block: "required" | "optional"; id: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reorder = useReorderAddonGroups();

  const byId = new Map(groups.map((g) => [g.id, g]));

  function dropOn(block: "required" | "optional", targetId: string) {
    if (!dragged || dragged.block !== block || dragged.id === targetId) return;
    const setter = block === "required" ? setRequiredIds : setOptionalIds;
    setter((prev) => {
      const from = prev.indexOf(dragged.id);
      const to = prev.indexOf(targetId);
      if (from === -1 || to === -1) return prev;
      const next = [...prev];
      next.splice(from, 1);
      next.splice(to, 0, dragged.id);
      return next;
    });
    setDragged(null);
  }

  async function save() {
    setError(null);
    try {
      await reorder.mutateAsync({ required: requiredIds, optional: optionalIds });
      onClose();
    } catch {
      setError("No pudimos guardar el orden. Probá de nuevo.");
    }
  }

  const renderBlock = (title: string, block: "required" | "optional", ids: string[], setter: (next: string[]) => void) => (
    <div className="flex flex-col gap-2">
      <h3 className="m-0 text-xs font-bold tracking-wide text-muted uppercase">{title}</h3>
      {ids.length === 0 ? (
        <p className="m-0 rounded-xl border border-dashed border-line px-3 py-2.5 text-sm text-muted">
          Sin grupos {block === "required" ? "obligatorios" : "opcionales"}.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {ids.map((id, index) => {
            const group = byId.get(id);
            if (!group) return null;
            return (
              <li
                key={id}
                draggable
                onDragStart={() => setDragged({ block, id })}
                onDragOver={(e) => {
                  if (dragged?.block === block) e.preventDefault();
                }}
                onDrop={() => dropOn(block, id)}
                onDragEnd={() => setDragged(null)}
                className="flex cursor-grab items-center justify-between gap-2 rounded-xl border border-line bg-white px-3 py-2 active:cursor-grabbing"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <svg aria-hidden="true" viewBox="0 0 10 16" className="size-4 shrink-0 fill-muted">
                    <circle cx="2" cy="2" r="1.5" />
                    <circle cx="8" cy="2" r="1.5" />
                    <circle cx="2" cy="8" r="1.5" />
                    <circle cx="8" cy="8" r="1.5" />
                    <circle cx="2" cy="14" r="1.5" />
                    <circle cx="8" cy="14" r="1.5" />
                  </svg>
                  <span className="w-4 shrink-0 text-xs font-bold text-muted">{index + 1}</span>
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-bold text-ink">{group.title}</span>
                    <span className="text-xs text-muted">{formatAddonGroupSummary(group)}</span>
                  </div>
                </div>
                <ReorderButtons
                  name={group.title}
                  isFirst={index === 0}
                  isLast={index === ids.length - 1}
                  onMove={(dir) => setter(moveId(ids, index, dir))}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  return (
    <Modal title="Ordenar grupos de adicionales" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="m-0 text-sm text-muted">
          Los grupos obligatorios siempre aparecen primero. Arrastrá o usá las flechas para ordenar cada bloque.
        </p>

        {renderBlock("Obligatorios", "required", requiredIds, setRequiredIds)}
        {renderBlock("Opcionales", "optional", optionalIds, setOptionalIds)}

        {error && <Notice tone="error">{error}</Notice>}

        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button type="button" variant="outline" disabled={reorder.isPending} onClick={onClose} className="px-5">
            Cancelar
          </Button>
          <Button type="button" disabled={reorder.isPending} loading={reorder.isPending} onClick={save} className="px-5">
            {reorder.isPending ? "Guardando…" : "Guardar orden"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
