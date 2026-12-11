import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import type {
  Catalog,
  Category,
  CreateProductInput,
  Ingredient,
  MenuCopyCounts,
  MenuExportInput,
  MenuExportResponse,
  MenuImportInput,
  Product,
  ProductCopyInput,
  ProductCopyResponse,
  ProductPhotoUploadResult,
  ReplaceIngredientsResult,
  TransferTarget,
  TransferTargetCategory,
  TransferTargetsResponse,
  UpdateProductInput,
} from "@menucito/shared";
import { api, useActiveRestaurantId } from "./restaurant";
import { useSession } from "./session";

export const CATALOG_KEY = ["catalog"] as const;
export const TRANSFER_TARGETS_KEY = ["menu", "transfer-targets"] as const;

/** Catalog query key of the logged-in user; product queries live under it so one invalidation refreshes all. */
function useCatalogKey(): QueryKey {
  const { data: session } = useSession();
  return [...CATALOG_KEY, session?.user.id];
}

/** Every category with its products, plus the plan usage. */
export function useCatalog(allowed = true) {
  const queryKey = useCatalogKey();
  return useQuery({
    queryKey,
    // `allowed` is false for a member without `menu.view`: the API would answer 403.
    enabled: Boolean(queryKey[1]) && allowed,
    queryFn: () => api<Catalog>("/api/categories"),
  });
}

/** One product, for the editor. */
export function useProduct(id: string | undefined) {
  const catalogKey = useCatalogKey();
  return useQuery({
    queryKey: [...catalogKey, "product", id],
    enabled: Boolean(catalogKey[1] && id),
    queryFn: () => api<Product>(`/api/products/${id}`),
  });
}

/** Mutation that refreshes the catalog (and every product under it) when it settles. */
function useCatalogMutation<TVariables, TResult>(mutationFn: (variables: TVariables) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: CATALOG_KEY }),
  });
}

const jsonBody = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export function useCreateCategory() {
  return useCatalogMutation((name: string) => api<Category>("/api/categories", jsonBody("POST", { name })));
}

export function useRenameCategory() {
  return useCatalogMutation(({ id, name }: { id: string; name: string }) =>
    api<Category>(`/api/categories/${id}`, jsonBody("PATCH", { name })),
  );
}

/** Marks (or unmarks) the featured category; marking one moves the star from the previous one. */
export function useSetFeaturedCategory() {
  return useCatalogMutation(({ id, featured }: { id: string; featured: boolean }) =>
    api<void>(`/api/categories/${id}/featured`, jsonBody("PUT", { featured })),
  );
}

export function useDeleteCategory() {
  return useCatalogMutation((id: string) => api<void>(`/api/categories/${id}`, { method: "DELETE" }));
}

export function useCreateProduct() {
  return useCatalogMutation((input: CreateProductInput) => api<Product>("/api/products", jsonBody("POST", input)));
}

export function useUpdateProduct() {
  return useCatalogMutation(({ id, ...input }: UpdateProductInput & { id: string }) =>
    api<Product>(`/api/products/${id}`, jsonBody("PATCH", input)),
  );
}

export function useDeleteProduct() {
  return useCatalogMutation((id: string) => api<void>(`/api/products/${id}`, { method: "DELETE" }));
}

/** Replaces the whole ingredient list of a product (Pro only; the API answers 403 `PLAN_FEATURE` otherwise). */
export function useReplaceIngredients() {
  return useCatalogMutation(({ id, ingredients }: { id: string; ingredients: Ingredient[] }) =>
    api<ReplaceIngredientsResult>(`/api/products/${id}/ingredients`, jsonBody("PUT", { ingredients })),
  );
}

/** Uploads an already normalized WebP photo (see `normalizeProductPhoto`). */
export function useUploadProductPhoto() {
  return useCatalogMutation(({ id, webp }: { id: string; webp: Blob }) => {
    const form = new FormData();
    form.append("file", webp, "photo.webp");
    return api<ProductPhotoUploadResult>(`/api/products/${id}/photo`, { method: "PUT", body: form });
  });
}

export function useRemoveProductPhoto() {
  return useCatalogMutation((id: string) => api<void>(`/api/products/${id}/photo`, { method: "DELETE" }));
}

/**
 * Mutation that sends a new order and applies it to the cached catalog right away (optimistic),
 * rolling back if the request fails.
 */
function useOptimisticCatalogMutation<TVariables>(
  mutationFn: (variables: TVariables) => Promise<void>,
  apply: (catalog: Catalog, variables: TVariables) => Catalog,
) {
  const queryClient = useQueryClient();
  const queryKey = useCatalogKey();
  return useMutation({
    mutationFn,
    onMutate: async (variables: TVariables) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<Catalog>(queryKey);
      if (previous) queryClient.setQueryData(queryKey, apply(previous, variables));
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: CATALOG_KEY }),
  });
}

/** `items` sorted as `ids`, with `position` rewritten to match. */
function sortByIds<T extends { id: string; position: number }>(items: T[], ids: readonly string[]): T[] {
  const index = new Map(ids.map((id, position) => [id, position]));
  return items
    .map((item) => ({ ...item, position: index.get(item.id) ?? item.position }))
    .sort((a, b) => a.position - b.position);
}

export function useReorderCategories() {
  return useOptimisticCatalogMutation(
    (ids: string[]) => api<void>("/api/categories/order", jsonBody("PUT", { ids })),
    (catalog, ids) => ({ ...catalog, categories: sortByIds(catalog.categories, ids) }),
  );
}

export function useReorderProducts() {
  return useOptimisticCatalogMutation(
    ({ categoryId, ids }: { categoryId: string; ids: string[] }) =>
      api<void>(`/api/categories/${categoryId}/products/order`, jsonBody("PUT", { ids })),
    (catalog, { categoryId, ids }) => ({
      ...catalog,
      categories: catalog.categories.map((category) =>
        category.id === categoryId ? { ...category, products: sortByIds(category.products, ids) } : category,
      ),
    }),
  );
}

/** Toggles "Disponible"/"Agotado" from the list, updating the cached catalog right away. */
export function useToggleAvailability() {
  return useOptimisticCatalogMutation(
    async ({ id, available }: { id: string; available: boolean }) => {
      await api<Product>(`/api/products/${id}`, jsonBody("PATCH", { available }));
    },
    (catalog, { id, available }) => ({
      ...catalog,
      categories: catalog.categories.map((category) => ({
        ...category,
        products: category.products.map((product) => (product.id === id ? { ...product, available } : product)),
      })),
    }),
  );
}

/** Accessible sibling locales for Import/Export menu and single-product "Llevar a otro local" (spec 20b). */
export function useTransferTargets(productId?: string, enabled = true) {
  const { data: session } = useSession();
  const activeRestaurantId = useActiveRestaurantId();
  const query = productId ? `?productId=${encodeURIComponent(productId)}` : "";
  return useQuery({
    queryKey: [...TRANSFER_TARGETS_KEY, session?.user.id, activeRestaurantId, productId ?? null],
    enabled: Boolean(session?.user.id) && enabled,
    queryFn: () => api<TransferTargetsResponse>(`/api/menu/transfer-targets${query}`),
  });
}

function useMenuTransferMutation<TVariables, TResult>(mutationFn: (variables: TVariables) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: CATALOG_KEY });
      void queryClient.invalidateQueries({ queryKey: TRANSFER_TARGETS_KEY });
    },
  });
}

export function useImportMenu() {
  return useMenuTransferMutation((input: MenuImportInput) =>
    api<MenuCopyCounts>("/api/menu/import", jsonBody("POST", input)),
  );
}

export function useExportMenu() {
  return useMenuTransferMutation((input: MenuExportInput) =>
    api<MenuExportResponse>("/api/menu/export", jsonBody("POST", input)),
  );
}

export function useCopyProductTo() {
  return useMenuTransferMutation(({ productId, ...input }: ProductCopyInput & { productId: string }) =>
    api<ProductCopyResponse>(`/api/products/${productId}/copy-to`, jsonBody("POST", input)),
  );
}

/** Short note describing how a target locale's menu looks right now (spec 20b, story 9). */
export function formatTargetMenuSummary(categories: readonly TransferTargetCategory[]): string {
  if (categories.length === 0) return "Menú vacío";
  if (categories.length === 1) return `Ya tiene ${categories[0]!.name}`;
  if (categories.length === 2) return `Ya tiene ${categories[0]!.name} y ${categories[1]!.name}`;
  return `Ya tiene ${categories[0]!.name}, ${categories[1]!.name} y ${categories.length - 2} más`;
}

/** Pre-flight note shown under each destination locale in "Llevar a otro local" (spec 20b, story 13). */
export function formatProductTargetNote(target: TransferTarget, categoryName: string): string {
  switch (target.status) {
    case "paused":
      return "Pausado";
    case "exists":
      return "Ya existe un producto con ese nombre";
    case "missingCategory":
      return `No tiene la categoría ${target.missingCategoryName ?? categoryName}: la creamos`;
    case "ok":
      return `Listo para agregar en ${categoryName}`;
  }
}

/** Footer summary shown in the Import/Export modal ("3 categorías a EbBurger Zona 2"). */
export function formatTransferFooterSummary(
  mode: "import" | "export",
  categoryCount: number,
  localeNames: readonly string[],
): string {
  if (categoryCount === 0 || localeNames.length === 0) return "";
  const cats = categoryCount === 1 ? "1 categoría" : `${categoryCount} categorías`;
  if (mode === "import") return `${cats} desde ${localeNames[0]}`;
  if (localeNames.length === 1) return `${cats} a ${localeNames[0]}`;
  if (localeNames.length === 2) return `${cats} a ${localeNames[0]} y ${localeNames[1]}`;
  return `${cats} a ${localeNames.length} locales`;
}
