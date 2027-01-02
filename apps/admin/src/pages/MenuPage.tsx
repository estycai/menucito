import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import {
  CATALOG_MESSAGES,
  PRODUCT_NAME_MAX_LENGTH,
  formatArs,
  planLimitsFor,
  type CatalogUsage,
  type CategoryWithProducts,
  type Product,
} from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { CategoryNameForm } from "@/components/CategoryNameForm";
import { FeaturedToggle } from "@/components/FeaturedToggle";
import { AddonGroupsDialog } from "@/components/menu/AddonGroupsDialog";
import { CopyProductDialog } from "@/components/menu/CopyProductDialog";
import { MenuTransferDialog, type MenuTransferMode } from "@/components/menu/MenuTransferDialog";
import { ReorderButtons } from "@/components/ReorderButtons";
import { Button } from "@/components/ui/button";
import { ActionsMenu, type ActionsMenuItem } from "@/components/users/ActionsMenu";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import {
  useCatalog,
  useCreateCategory,
  useCreateProduct,
  useDeleteCategory,
  useDeleteProduct,
  useRenameCategory,
  useReorderCategories,
  useReorderProducts,
  useToggleAvailability,
} from "@/lib/catalog";
import { useAccess } from "@/lib/access";
import { menuNotice } from "@/lib/menu-notice";
import { moveId } from "@/lib/order";
import { planName } from "@/lib/plans";
import { ApiError, useMyRestaurant } from "@/lib/restaurant";
import { cn } from "@/lib/utils";

/** `?category=all` shows every category's products instead of one. */
const ALL_CATEGORIES = "all";

/** How long the notice sent by the product editor stays on screen. */
const NOTICE_MS = 5000;

const confirmDelete =(name: string) => window.confirm(`¿Eliminar «${name}»? No se puede deshacer.`);

function usageText(usage: CatalogUsage, plan: string) {
  return usage.maxProducts === null
    ? `${usage.products} productos`
    : `${usage.products} de ${usage.maxProducts} productos en el plan ${planName(plan)}`;
}

/** "Mi menú": categories (aside on desktop, chips on phones) and the products of the selected one. */
export function MenuPage() {
  const navigate = useNavigate();
  // `RequireRestaurant` guarantees the restaurant is loaded.
  const { data: restaurant } = useMyRestaurant();
  // `menu.view` shows the menu; changing it needs `menu.edit` (spec 12, scenario 41).
  const canEdit = useAccess().can("menu.edit");
  const { data: catalog, isPending, isError } = useCatalog();
  // The selected category lives in the URL, so coming back from the editor keeps it.
  const [params, setParams] = useSearchParams();
  const selectedId = params.get("category");
  const setSelectedId = (id: string) => setParams({ category: id }, { replace: true });
  const [creating, setCreating] = useState(false);
  const [addonsOpen, setAddonsOpen] = useState(false);
  const [transferMode, setTransferMode] = useState<MenuTransferMode | null>(null);
  const [copyingProduct, setCopyingProduct] = useState<{ product: Product; categoryName: string } | null>(null);
  const createCategory = useCreateCategory();
  const createProduct = useCreateProduct();

  // The editor sends us here with `state.notice` after a save or a 404 (a fresh mount). Keep it in local state, then drop it
  // from the history entry (replace, same URL) so a refresh or a later visit does not repeat it.
  const location = useLocation();
  const [notice, setNotice] = useState(() => menuNotice(location.state));
  useEffect(() => {
    if (menuNotice(location.state)) {
      navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    }
  }, [location.state, location.pathname, location.search, navigate]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  if (!restaurant) return null;

  const categories = catalog?.categories ?? [];
  const showAll = selectedId === ALL_CATEGORIES && categories.length > 0;
  const selected = showAll ? null : (categories.find((category) => category.id === selectedId) ?? categories[0] ?? null);
  const usage = catalog?.usage;
  const atLimit = Boolean(usage && usage.maxProducts !== null && usage.products >= usage.maxProducts);
  const canCreateProduct = categories.length > 0 && !atLimit;
  const canTransfer = canEdit && restaurant.locales.length >= 2;

  const transferMenuItems: readonly ActionsMenuItem[] = [
    { label: "Importar de otro local", onSelect: () => setTransferMode("import") },
    { label: "Exportar a otro local", onSelect: () => setTransferMode("export") },
  ];

  function newProduct() {
    // The editor falls back to the first category when none is requested.
    navigate(selected ? `/menu/products/new?category=${encodeURIComponent(selected.id)}` : "/menu/products/new");
  }

  const newProductButton = (className: string) =>
    canEdit && (
    <Button type="button" className={cn("min-h-12 rounded-xl px-[22px] text-[15px]", className)} disabled={!canCreateProduct} onClick={newProduct}>
      Nuevo producto
    </Button>
    );

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-5 pb-20 md:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 className="m-0 font-display text-[28px] font-extrabold sm:text-[32px]">Mi menú</h1>
          {usage && <span className="text-sm text-muted">{usageText(usage, restaurant.plan)}</span>}
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-12 rounded-xl px-4 text-[15px]"
            onClick={() => setAddonsOpen(true)}
          >
            Adicionales
          </Button>
          {newProductButton("hidden md:inline-flex")}
          {canTransfer && <ActionsMenu label="Opciones de menú" items={transferMenuItems} />}
        </div>
      </div>

      {!canEdit && <Notice tone="info">Solo podés ver el menú.</Notice>}
      {notice === "saved" && <Notice tone="success">Producto guardado.</Notice>}
      {notice === "gone" && <Notice tone="error">Este producto ya no existe.</Notice>}

      {atLimit && <Notice tone="error">Llegaste al límite de productos del plan {planName(restaurant.plan)}.</Notice>}

      {isPending ? (
        <MenuSkeleton />
      ) : isError ? (
        <Notice tone="error">No pudimos cargar tu menú. Recargá la página para intentar de nuevo.</Notice>
      ) : (
        <div className="flex flex-col gap-5 md:flex-row md:items-start">
          <nav aria-label="Categorías" className="min-w-0 md:w-[260px] md:shrink-0">
            <div className="flex flex-col gap-2 md:gap-1 md:rounded-2xl md:border md:border-line md:bg-white md:p-3">
              <span className="hidden px-2.5 py-2 text-xs font-bold tracking-[.05em] text-muted md:block">CATEGORÍAS</span>
              <ul className="-mx-4 m-0 flex list-none gap-2 overflow-x-auto px-4 pb-1 sm:-mx-8 sm:px-8 md:mx-0 md:flex-col md:gap-1 md:overflow-visible md:px-0 md:pb-0">
                {categories.length > 1 && (
                  <li className="shrink-0">
                    <button
                      type="button"
                      aria-current={showAll ? "true" : undefined}
                      onClick={() => setSelectedId(ALL_CATEGORIES)}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-4 text-[15px] whitespace-nowrap md:w-full md:justify-between md:rounded-md md:border-0 md:px-3",
                        showAll ? "border-primary/40 bg-nav-active font-bold text-link" : "border-line bg-white text-ink md:hover:bg-bg",
                      )}
                    >
                      <span>Ver todas</span>
                      <span className={cn("text-[13px]", !showAll && "text-muted")}>
                        {categories.reduce((total, category) => total + category.products.length, 0)}
                      </span>
                    </button>
                  </li>
                )}
                {categories.map((category) => {
                  const active = category.id === selected?.id;
                  return (
                    <li key={category.id} className="shrink-0">
                      <button
                        type="button"
                        aria-current={active ? "true" : undefined}
                        onClick={() => setSelectedId(category.id)}
                        className={cn(
                          "flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-4 text-[15px] whitespace-nowrap md:w-full md:justify-between md:rounded-md md:border-0 md:px-3",
                          active ? "border-primary/40 bg-nav-active font-bold text-link" : "border-line bg-white text-ink md:hover:bg-bg",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          {category.featured && (
                            <span aria-hidden="true" className="shrink-0">
                              ★
                            </span>
                          )}
                          <span className="max-w-[200px] truncate md:max-w-none">{category.name}</span>
                          {category.featured && <span className="sr-only">(destacada)</span>}
                        </span>
                        <span className={cn("text-[13px]", !active && "text-muted")}>{category.products.length}</span>
                      </button>
                    </li>
                  );
                })}
                {canEdit && (
                <li className="shrink-0">
                  <button
                    type="button"
                    onClick={() => setCreating(true)}
                    className="min-h-11 cursor-pointer rounded-full border border-dashed border-line-strong bg-transparent px-4 text-sm font-bold whitespace-nowrap text-muted md:mt-1.5 md:w-full md:rounded-md"
                  >
                    + Nueva categoría
                  </button>
                </li>
                )}
              </ul>
              {canEdit && creating && (
                <div className="rounded-2xl border border-line bg-white p-3 md:border-0 md:p-0 md:pt-2">
                  <CategoryNameForm
                    label="Nombre de la categoría"
                    submitLabel="Crear"
                    onCancel={() => setCreating(false)}
                    onSubmit={async (name) => {
                      const category = await createCategory.mutateAsync(name);
                      setSelectedId(category.id);
                      setCreating(false);
                    }}
                  />
                </div>
              )}
            </div>
          </nav>

          {showAll ? (
            <div className="flex min-w-0 flex-1 flex-col gap-5">
              {categories.map((category) => (
                <CategorySection
                  key={category.id}
                  category={category}
                  categories={categories}
                  canEdit={canEdit}
                  canDuplicate={canEdit && !atLimit}
                  canTransfer={canTransfer}
                  plan={restaurant.plan}
                  onCopyProduct={(product) => setCopyingProduct({ product, categoryName: category.name })}
                  onDuplicateProduct={async (product) => {
                    const suffix = " (copia)";
                    const dupName = `${product.name.slice(0, Math.max(1, PRODUCT_NAME_MAX_LENGTH - suffix.length)).trimEnd()}${suffix}`;
                    const isPro = planLimitsFor(restaurant.plan).variantsAndAddons;
                    await createProduct.mutateAsync({
                      categoryId: product.categoryId,
                      name: dupName,
                      description: product.description,
                      priceCents: product.priceCents,
                      available: product.available,
                      ...(isPro && product.variants.length > 0
                        ? {
                            variants: product.variants.map((v) => ({
                              name: v.name,
                              priceCents: v.priceCents,
                              costCents: v.costCents,
                              visible: v.visible,
                              available: v.available,
                            })),
                          }
                        : {}),
                      ...(isPro && product.addonGroupIds.length > 0 ? { addonGroupIds: product.addonGroupIds } : {}),
                    });
                  }}
                />
              ))}
            </div>
          ) : selected ? (
            <CategorySection
              key={selected.id}
              category={selected}
              categories={categories}
              canEdit={canEdit}
              canDuplicate={canEdit && !atLimit}
              canTransfer={canTransfer}
              plan={restaurant.plan}
              onCopyProduct={(product) => setCopyingProduct({ product, categoryName: selected.name })}
              onDuplicateProduct={async (product) => {
                const suffix = " (copia)";
                const dupName = `${product.name.slice(0, Math.max(1, PRODUCT_NAME_MAX_LENGTH - suffix.length)).trimEnd()}${suffix}`;
                const isPro = planLimitsFor(restaurant.plan).variantsAndAddons;
                await createProduct.mutateAsync({
                  categoryId: product.categoryId,
                  name: dupName,
                  description: product.description,
                  priceCents: product.priceCents,
                  available: product.available,
                  ...(isPro && product.variants.length > 0
                    ? {
                        variants: product.variants.map((v) => ({
                          name: v.name,
                          priceCents: v.priceCents,
                          costCents: v.costCents,
                          visible: v.visible,
                          available: v.available,
                        })),
                      }
                    : {}),
                  ...(isPro && product.addonGroupIds.length > 0 ? { addonGroupIds: product.addonGroupIds } : {}),
                });
              }}
            />
          ) : (
            <section className="min-w-0 flex-1 rounded-2xl border border-line bg-white p-6">
              <p className="m-0 text-[15px] text-muted">
                {canEdit
                  ? "Todavía no tenés categorías. Creá la primera para empezar a cargar productos."
                  : "Todavía no hay categorías."}
              </p>
            </section>
          )}
        </div>
      )}

      {/* Phones: "Nuevo producto" stays reachable at the bottom of the screen. */}
      {canEdit && (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-bg/95 px-4 py-3 backdrop-blur sm:px-8 md:hidden">
          {newProductButton("w-full")}
        </div>
      )}

      {transferMode && (
        <MenuTransferDialog
          initialMode={transferMode}
          activeCategories={categories}
          onClose={() => setTransferMode(null)}
        />
      )}

      {copyingProduct && (
        <CopyProductDialog
          product={copyingProduct.product}
          categoryName={copyingProduct.categoryName}
          onClose={() => setCopyingProduct(null)}
        />
      )}

      {addonsOpen && (
        <AddonGroupsDialog
          plan={restaurant.plan}
          canEdit={canEdit}
          categories={categories}
          onClose={() => setAddonsOpen(false)}
        />
      )}
    </div>
  );
}

function CategorySection({
  category,
  categories,
  canEdit,
  canDuplicate,
  canTransfer,
  onCopyProduct,
  onDuplicateProduct,
}: {
  category: CategoryWithProducts;
  categories: CategoryWithProducts[];
  canEdit: boolean;
  canDuplicate: boolean;
  canTransfer: boolean;
  plan: string;
  onCopyProduct: (product: Product) => void;
  onDuplicateProduct: (product: Product) => Promise<void>;
}) {
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rename = useRenameCategory();
  const remove = useDeleteCategory();
  const removeProduct = useDeleteProduct();
  const reorderCategories = useReorderCategories();
  const reorderProducts = useReorderProducts();
  const toggle = useToggleAvailability();
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);

  const index = categories.findIndex((c) => c.id === category.id);
  const ids = categories.map((c) => c.id);
  const productIds = category.products.map((p) => p.id);

  function onDelete() {
    if (!confirmDelete(category.name)) return;
    setError(null);
    remove.mutate(category.id, {
      onError: (cause) =>
        setError(
          cause instanceof ApiError && cause.code === "CATEGORY_NOT_EMPTY"
            ? CATALOG_MESSAGES.categoryNotEmpty
            : "No pudimos eliminar la categoría. Probá de nuevo.",
        ),
    });
  }

  const onActionError = () => setError("No pudimos guardar el cambio. Probá de nuevo.");

  return (
    <section aria-label={category.name} className="@container flex min-w-0 flex-1 flex-col rounded-2xl border border-line bg-white">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-4 py-3 md:px-5">
        {canEdit && renaming ? (
          <CategoryNameForm
            label="Nuevo nombre de la categoría"
            initialName={category.name}
            submitLabel="Guardar"
            onCancel={() => setRenaming(false)}
            onSubmit={async (name) => {
              await rename.mutateAsync({ id: category.id, name });
              setRenaming(false);
            }}
          />
        ) : (
          <>
            <h2 className="m-0 min-w-0 flex-[1_1_100%] font-display text-xl font-extrabold break-words @lg:flex-1">{category.name}</h2>
            {canEdit && (
            <div className="-ml-2 flex flex-wrap items-center @lg:ml-0">
              <FeaturedToggle categoryId={category.id} categoryName={category.name} featured={category.featured} onError={onActionError} />
              <Button type="button" variant="ghost" className="min-h-11 px-3 text-sm" onClick={() => setRenaming(true)}>
                Renombrar
              </Button>
              <Button type="button" variant="ghost" className="min-h-11 px-3 text-sm text-danger" disabled={remove.isPending} loading={remove.isPending} onClick={onDelete}>
                Eliminar
              </Button>
              <ReorderButtons
                name={category.name}
                isFirst={index === 0}
                isLast={index === categories.length - 1}
                onMove={(direction) => {
                  setError(null);
                  reorderCategories.mutate(moveId(ids, index, direction), { onError: onActionError });
                }}
              />
            </div>
            )}
          </>
        )}
      </header>

      {error && (
        <div className="px-4 pt-3 md:px-5">
          <Notice tone="error">{error}</Notice>
        </div>
      )}

      {category.products.length === 0 ? (
        <p className="m-0 px-4 py-6 text-[15px] text-muted md:px-5">Esta categoría todavía no tiene productos.</p>
      ) : (
        <ul className="m-0 list-none p-0">
          {category.products.map((product, i) => (
            <ProductRow
              key={product.id}
              product={product}
              isFirst={i === 0}
              isLast={i === category.products.length - 1}
              canEdit={canEdit}
              busy={duplicatingId === product.id || (removeProduct.isPending && removeProduct.variables === product.id)}
              onMove={(direction) => {
                setError(null);
                reorderProducts.mutate(
                  { categoryId: category.id, ids: moveId(productIds, i, direction) },
                  { onError: onActionError },
                );
              }}
              onToggle={() => {
                setError(null);
                toggle.mutate({ id: product.id, available: !product.available }, { onError: onActionError });
              }}
              onCopyTo={canTransfer ? () => onCopyProduct(product) : undefined}
              onDuplicate={
                canDuplicate
                  ? () => {
                      setError(null);
                      setDuplicatingId(product.id);
                      void onDuplicateProduct(product)
                        .catch(onActionError)
                        .finally(() => setDuplicatingId(null));
                    }
                  : undefined
              }
              onDelete={() => {
                if (!confirmDelete(product.name)) return;
                setError(null);
                removeProduct.mutate(product.id, { onError: onActionError });
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function ProductRow({
  product,
  isFirst,
  isLast,
  canEdit,
  busy,
  onMove,
  onToggle,
  onCopyTo,
  onDuplicate,
  onDelete,
}: {
  product: Product;
  /** Without `menu.edit` the availability is a label and there is no reordering. */
  canEdit: boolean;
  /** It is being duplicated or deleted from its menu. */
  busy: boolean;
  isFirst: boolean;
  isLast: boolean;
  onMove: (direction: -1 | 1) => void;
  onToggle: () => void;
  onCopyTo?: () => void;
  onDuplicate?: () => void;
  onDelete: () => void;
}) {
  const navigate = useNavigate();
  const price = product.variants.length > 0 ? `desde ${formatArs(product.priceCents)}` : formatArs(product.priceCents);
  const menuItems: ActionsMenuItem[] = [
    { label: "Editar", onSelect: () => navigate(`/menu/products/${product.id}`) },
    { label: product.available ? "Marcar agotado" : "Marcar disponible", onSelect: onToggle },
    ...(onDuplicate ? [{ label: "Duplicar", onSelect: onDuplicate }] : []),
    ...(onCopyTo ? [{ label: "Llevar a otro local", onSelect: onCopyTo }] : []),
    { label: "Eliminar", danger: true, onSelect: onDelete },
  ];

  return (
    <li className="flex items-center gap-2 border-b border-line-soft py-2.5 pr-2 pl-3 last:border-b-0 @lg:gap-4 @lg:py-3.5 @lg:pr-3 @lg:pl-5">
      <Link to={`/menu/products/${product.id}`} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 @lg:gap-4">
        {product.imageUrl ? (
          <img src={product.imageUrl} alt="" className="size-14 shrink-0 rounded-xl bg-tab object-cover" />
        ) : (
          <span aria-hidden="true" className="size-14 shrink-0 rounded-xl bg-tab" />
        )}
        <span className="flex min-w-0 flex-col gap-0.5">
          <b className="truncate text-[15px]">{product.name}</b>
          <span className="text-sm font-bold @lg:hidden">{price}</span>
          {product.description && <span className="hidden truncate text-[13px] text-muted @lg:block">{product.description}</span>}
        </span>
      </Link>
      <b className="hidden shrink-0 text-[15px] @lg:block">{price}</b>
      <div className="flex shrink-0 flex-col items-end @lg:flex-row @lg:items-center @lg:gap-1">
        {canEdit ? (
          <button
            type="button"
            onClick={onToggle}
            aria-label={product.available ? `${product.name}: disponible. Marcar como agotado` : `${product.name}: agotado. Marcar como disponible`}
            className="inline-flex min-h-11 cursor-pointer items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <AvailabilityBadge available={product.available} />
          </button>
        ) : (
          <AvailabilityBadge available={product.available} />
        )}
        {canEdit && (
          <div className="flex items-center">
            <ReorderButtons name={product.name} isFirst={isFirst} isLast={isLast} onMove={onMove} />
            <ActionsMenu label={`Acciones de ${product.name}`} items={menuItems} busy={busy} />
          </div>
        )}
      </div>
    </li>
  );
}

function AvailabilityBadge({ available }: { available: boolean }) {
  return (
    <span
      className={cn(
        "rounded-full px-3 py-1.5 text-[13px] font-bold",
        available ? "bg-success-soft text-success" : "bg-tab text-muted",
      )}
    >
      {available ? "Disponible" : "Agotado"}
    </span>
  );
}

/** Categories on the side and the products of one of them, like the loaded page. */
function MenuSkeleton() {
  return (
    <SkeletonRegion label="Cargando tu menú" className="flex flex-col gap-5 md:flex-row md:items-start">
      <div className="flex gap-2 overflow-hidden md:w-[260px] md:shrink-0 md:flex-col md:rounded-2xl md:border md:border-line md:bg-white md:p-3">
        {[0, 1, 2, 3, 4].map((item) => (
          <Skeleton key={item} className="h-11 w-28 shrink-0 rounded-full md:w-full md:rounded-md" />
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2 rounded-2xl border border-line bg-white p-4 sm:p-6">
        <Skeleton className="mb-2 h-7 w-1/3" />
        {[0, 1, 2, 3, 4].map((item) => (
          <div key={item} className="flex items-center gap-3 rounded-xl border border-line p-3">
            <Skeleton className="size-14 shrink-0 rounded-xl" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton className="w-2/5" />
              <Skeleton className="h-3 w-3/4" />
            </div>
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}
