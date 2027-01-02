import { ADDON_GROUPS_MAX_PER_PRODUCT, formatArs, planLimitsFor, type AddonGroup, type Product } from "@menucito/shared";
import { ProLock } from "@/components/ProLock";
import { VariantsEditor } from "@/components/VariantsEditor";
import { SkeletonList } from "@/components/ui/skeleton";
import { formatAddonGroupSummary } from "@/lib/addon-groups";
import type { DraftVariant, VariantFieldErrors } from "@/lib/variant-form";

/**
 * The Pro sections of the product editor:
 * 1. "Variantes del producto" (editable on Pro; read-only on Basic when saved).
 * 2. "Adicionales" (multi-select of restaurant addon groups on Pro; locked on Basic).
 */
export function ProductProSections({
  product,
  plan,
  variants,
  variantErrors,
  onVariantsChange,
  addonGroups,
  addonGroupsLoading,
  selectedAddonGroupIds,
  onAddonGroupIdsChange,
}: {
  product: Product | null;
  plan: string;
  variants: DraftVariant[];
  variantErrors: Record<string, VariantFieldErrors>;
  onVariantsChange: (next: DraftVariant[]) => void;
  addonGroups: readonly AddonGroup[];
  addonGroupsLoading: boolean;
  selectedAddonGroupIds: readonly string[];
  onAddonGroupIdsChange: (next: string[]) => void;
}) {
  const canCustomize = planLimitsFor(plan).variantsAndAddons;
  const selectedSet = new Set(selectedAddonGroupIds);

  function toggleGroup(id: string) {
    if (selectedSet.has(id)) {
      onAddonGroupIdsChange(selectedAddonGroupIds.filter((gid) => gid !== id));
    } else if (selectedAddonGroupIds.length < ADDON_GROUPS_MAX_PER_PRODUCT) {
      onAddonGroupIdsChange([...selectedAddonGroupIds, id]);
    }
  }

  return (
    <>
      {canCustomize ? (
        <VariantsEditor draft={variants} errors={variantErrors} onChange={onVariantsChange} />
      ) : (
        <ProLock
          title="Variantes del producto"
          description={
            (product?.variants.length ?? 0) > 0
              ? "Pasá a Pro para editar variantes. Mientras tanto, tus clientes pueden seguir pidiendo las variantes guardadas."
              : "Vendé el mismo producto en distintas opciones (ej. Simple, Doble, Triple), cada una con su precio y costo."
          }
        >
          <LockedVariants saved={product?.variants ?? []} />
        </ProLock>
      )}

      {canCustomize ? (
        <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-line bg-white p-4 sm:p-6">
          <div className="flex flex-col gap-1">
            <h2 className="m-0 font-display text-xl font-extrabold">Adicionales</h2>
            <p className="m-0 text-sm text-muted">
              Elegí qué grupos de adicionales se muestran en este producto.
            </p>
          </div>
          {addonGroupsLoading ? (
            <SkeletonList label="Cargando adicionales" rows={2} />
          ) : addonGroups.length === 0 ? (
            <p className="m-0 text-sm text-muted">
              Todavía no creaste grupos de adicionales. Crealos desde el botón «Adicionales» en Mi menú.
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line p-0">
              {addonGroups.map((group) => {
                const checked = selectedSet.has(group.id);
                const disabled = !checked && selectedAddonGroupIds.length >= ADDON_GROUPS_MAX_PER_PRODUCT;
                return (
                  <li key={group.id}>
                    <label className="flex min-h-12 cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5">
                      <span className="flex min-w-0 items-center gap-3">
                        <input
                          type="checkbox"
                          className="m-0 size-4 shrink-0 accent-primary"
                          checked={checked}
                          disabled={disabled}
                          onChange={() => toggleGroup(group.id)}
                        />
                        <span className="truncate text-sm font-semibold text-ink">
                          {group.title} · <span className="font-normal text-muted">{formatAddonGroupSummary(group)}</span>
                        </span>
                      </span>
                      {!group.visible && <span className="shrink-0 text-xs font-bold text-muted">Oculto</span>}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : (
        <ProLock
          title="Adicionales"
          description="Ofrecé bebidas, dips, combos o extras en tus productos, con selección obligatoria u opcional."
        />
      )}
    </>
  );
}

/** Saved variants stay visible (read-only) after a downgrade; otherwise show a static example. */
function LockedVariants({ saved }: { saved: Product["variants"] }) {
  if (saved.length > 0) {
    return (
      <div className="flex flex-col gap-2">
        <p className="m-0 text-sm font-bold text-ink">Variantes guardadas (solo lectura)</p>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[15px] text-ink">
          {saved.map((variant) => (
            <li key={variant.id} className="flex items-center justify-between gap-2 break-words">
              <span>
                {variant.name}
                {!variant.visible && " · Oculta"}
                {!variant.available && " · Agotada"}
              </span>
              <span className="font-bold">{formatArs(variant.priceCents)}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div inert className="flex flex-col gap-1.5 rounded-xl border border-line bg-white/60 p-3 text-[15px] text-ink">
      <span className="text-xs font-bold tracking-[.05em] text-muted">EJEMPLO</span>
      <div className="flex justify-between">
        <span>Simple</span>
        <span className="font-bold">$10.099</span>
      </div>
      <div className="flex justify-between">
        <span>Doble</span>
        <span className="font-bold">$13.799</span>
      </div>
    </div>
  );
}
