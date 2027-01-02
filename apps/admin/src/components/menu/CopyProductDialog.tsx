import { useState } from "react";
import { toast } from "sonner";
import { formatArs, type Product, type TransferTarget } from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { Modal } from "@/components/Modal";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SkeletonList } from "@/components/ui/skeleton";
import { formatProductTargetNote, useCopyProductTo, useTransferTargets } from "@/lib/catalog";
import { ApiError } from "@/lib/restaurant";
import { cn } from "@/lib/utils";

interface CopyProductDialogProps {
  product: Product;
  categoryName: string;
  onClose: () => void;
}

/**
 * Single-product "Llevar a otro local" modal: previews the product, lists accessible target locales
 * with their pre-flight notes ("Ya existe...", "No tiene la categoría...", "Pausado") and resolves
 * name collisions via "Actualizar" or "Agregarlo como '... (2)'" (spec 20b, stories 11-15).
 */
export function CopyProductDialog({ product, categoryName, onClose }: CopyProductDialogProps) {
  const targetsQuery = useTransferTargets(product.id, true);
  const copyProduct = useCopyProductTo();

  const targets = targetsQuery.data?.targets ?? [];
  const selectableTargets = targets.filter((target) => target.status !== "paused");

  const [pickedTargetId, setPickedTargetId] = useState<string>("");
  const [onConflict, setOnConflict] = useState<"update" | "duplicate">("update");
  const [error, setError] = useState<string | null>(null);

  const selectedTarget: TransferTarget | null =
    selectableTargets.find((target) => target.id === pickedTargetId) ?? selectableTargets[0] ?? null;

  const duplicateName = selectedTarget?.duplicateName ?? `${product.name} (2)`;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedTarget) return;
    setError(null);

    try {
      const result = await copyProduct.mutateAsync({
        productId: product.id,
        restaurantId: selectedTarget.id,
        onConflict: selectedTarget.status === "exists" ? onConflict : "update",
      });
      toast.success(
        result.action === "updated"
          ? `Actualizamos «${result.productName}» en ${result.restaurantName}.`
          : `Llevamos «${result.productName}» a ${result.restaurantName}.`,
      );
      onClose();
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause.message
          : "No pudimos llevar el producto. Probá de nuevo.",
      );
    }
  }

  return (
    <Modal title="Llevar a otro local" onClose={onClose}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div className="flex items-center gap-3 rounded-xl border border-line bg-bg/40 p-3">
          {product.imageUrl ? (
            <img src={product.imageUrl} alt="" className="size-14 shrink-0 rounded-xl bg-tab object-cover" />
          ) : (
            <span aria-hidden="true" className="size-14 shrink-0 rounded-xl bg-tab" />
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <b className="truncate text-[15px] text-ink">{product.name}</b>
            <span className="truncate text-xs text-muted">
              {categoryName} · {formatArs(product.priceCents)}
            </span>
            <span className="text-xs text-muted">En este local queda igual.</span>
          </div>
        </div>

        {targetsQuery.isPending ? (
          <SkeletonList label="Cargando destinos" rows={3} />
        ) : targetsQuery.isError ? (
          <Notice tone="error">No pudimos cargar tus otros locales. Cerrá y probá de nuevo.</Notice>
        ) : selectableTargets.length === 0 ? (
          <Notice tone="info">No tenés otros locales activos disponibles.</Notice>
        ) : (
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="mb-1.5 text-sm font-bold text-ink">Elegí el local de destino</legend>
            <div className="flex max-h-56 flex-col divide-y divide-line-soft overflow-y-auto rounded-xl border border-line bg-white">
              {targets.map((target) => {
                const paused = target.status === "paused";
                const checked = !paused && selectedTarget?.id === target.id;
                const note = formatProductTargetNote(target, categoryName);
                return (
                  <label
                    key={target.id}
                    className={cn(
                      "flex min-h-13 items-center gap-3 px-3.5 py-2.5 transition-colors",
                      paused
                        ? "cursor-not-allowed bg-bg/50 opacity-70"
                        : checked
                          ? "cursor-pointer bg-nav-active/50"
                          : "cursor-pointer hover:bg-bg/40",
                    )}
                  >
                    <input
                      type="radio"
                      name="copy-product-target"
                      value={target.id}
                      disabled={paused}
                      checked={checked}
                      onChange={() => {
                        setError(null);
                        setPickedTargetId(target.id);
                      }}
                      className="m-0 size-4 shrink-0 accent-primary"
                    />
                    <RestaurantAvatar name={target.name} logoUrl={target.logoUrl} size="sm" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-bold text-ink">{target.name}</span>
                        {paused && <Badge tone="warning">Pausado</Badge>}
                      </span>
                      <span
                        className={cn(
                          "truncate text-xs",
                          target.status === "exists" ? "font-medium text-warning" : "text-muted",
                        )}
                      >
                        {note}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        {selectedTarget?.status === "exists" && (
          <fieldset className="m-0 flex flex-col gap-2 rounded-xl border border-warning/30 bg-warning-soft p-3.5">
            <legend className="px-1 text-xs font-bold text-warning">
              Ya existe en {selectedTarget.name}. ¿Qué querés hacer?
            </legend>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg bg-white/80 p-2.5 text-sm">
              <input
                type="radio"
                name="copy-product-conflict"
                value="update"
                checked={onConflict === "update"}
                onChange={() => setOnConflict("update")}
                className="mt-0.5 size-4 shrink-0 accent-primary"
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-bold text-ink">Actualizar el de {selectedTarget.name}</span>
                <span className="text-xs text-muted">
                  Pisa precio, descripción, foto y variantes. Mantiene agotado y el orden.
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg bg-white/80 p-2.5 text-sm">
              <input
                type="radio"
                name="copy-product-conflict"
                value="duplicate"
                checked={onConflict === "duplicate"}
                onChange={() => setOnConflict("duplicate")}
                className="mt-0.5 size-4 shrink-0 accent-primary"
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-bold text-ink">Agregarlo como &lsquo;{duplicateName}&rsquo;</span>
                <span className="text-xs text-muted">Lo suma como un producto nuevo al final de la categoría.</span>
              </span>
            </label>
          </fieldset>
        )}

        {error && <Notice tone="error">{error}</Notice>}

        <div className="flex flex-col-reverse gap-3 pt-1 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" disabled={copyProduct.isPending} onClick={onClose} className="px-5">
            Cancelar
          </Button>
          <Button
            type="submit"
            disabled={!selectedTarget || copyProduct.isPending}
            loading={copyProduct.isPending}
            className="min-h-12 rounded-xl px-6 text-[15px]"
          >
            {copyProduct.isPending
              ? "Llevando…"
              : selectedTarget
                ? `Llevar a ${selectedTarget.name}`
                : "Llevar a otro local"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
