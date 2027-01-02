import { useEffect, useId, useState, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  CATALOG_MESSAGES,
  PRODUCT_DESCRIPTION_MAX_LENGTH,
  PRODUCT_NAME_MAX_LENGTH,
  formatArs,
  parseArsPrice,
  planLimitsFor,
  type CategoryWithProducts,
  type CreateProductRequest,
  type Product,
  type UpdateProductRequest,
} from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { FormField } from "@/components/FormField";
import { ReadOnlyFieldset } from "@/components/ReadOnlyFieldset";
import { ProductPhotoUploader } from "@/components/ProductPhotoUploader";
import { ProductProSections } from "@/components/ProductProSections";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SkeletonCards } from "@/components/ui/skeleton";
import { useAddonGroups } from "@/lib/addon-groups";
import {
  useCatalog,
  useCreateProduct,
  useDeleteProduct,
  useProduct,
  useUpdateProduct,
  useUploadProductPhoto,
} from "@/lib/catalog";
import { useAccess } from "@/lib/access";
import { attempt } from "@/lib/attempt";
import { PRODUCT_GONE_STATE, PRODUCT_SAVED_STATE, createdProductState, type CreatedProductState } from "@/lib/menu-notice";
import { planName } from "@/lib/plans";
import { ApiError, useMyRestaurant } from "@/lib/restaurant";
import { useDocumentTitle } from "@/lib/use-document-title";
import { cn } from "@/lib/utils";
import { parseDraftVariants, variantToDraft, type DraftVariant, type VariantFieldErrors } from "@/lib/variant-form";

function buildProductFormSchema(hasVariants: boolean) {
  return z.object({
    name: z
      .string()
      .trim()
      .min(1, CATALOG_MESSAGES.productNameRequired)
      .max(PRODUCT_NAME_MAX_LENGTH, CATALOG_MESSAGES.productNameTooLong),
    description: z.string().trim().max(PRODUCT_DESCRIPTION_MAX_LENGTH, CATALOG_MESSAGES.descriptionTooLong),
    categoryId: z.string().min(1, CATALOG_MESSAGES.categoryRequired),
    price: hasVariants
      ? z.string()
      : z
          .string()
          .trim()
          .min(1, CATALOG_MESSAGES.priceRequired)
          .refine((value) => parseArsPrice(value) !== null, CATALOG_MESSAGES.priceInvalid),
    available: z.boolean(),
  });
}

type ProductFormValues = {
  name: string;
  description: string;
  categoryId: string;
  price: string;
  available: boolean;
};

const textareaClass =
  "box-border w-full resize-none rounded-xl border border-line bg-white p-3 text-base text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 aria-[invalid=true]:border-danger";

/** "Editar producto" / "Nuevo producto". */
export function ProductEditorPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const canEdit = useAccess().can("menu.edit");
  const catalog = useCatalog();
  const product = useProduct(id);
  const notFound = product.error instanceof ApiError && product.error.status === 404;
  useDocumentTitle(id ? "Editar producto" : "Nuevo producto");

  useEffect(() => {
    if (notFound) navigate("/menu", { replace: true });
  }, [notFound, navigate]);

  if (!id && !canEdit) return <Navigate to="/menu" replace />;

  if (catalog.isError || (product.isError && !notFound)) {
    return (
      <EditorShell title="Producto">
        <Notice tone="error">No pudimos cargar el producto. Recargá la página para intentar de nuevo.</Notice>
      </EditorShell>
    );
  }
  if (!catalog.data || (id && !product.data)) {
    return (
      <EditorShell title={id ? "Editar producto" : "Nuevo producto"}>
        <SkeletonCards label="Cargando el producto" cards={2} fields={3} />
      </EditorShell>
    );
  }

  return (
    <ProductForm
      key={id ?? "new"}
      product={product.data ?? null}
      categories={catalog.data.categories}
      atLimit={catalog.data.usage.maxProducts !== null && catalog.data.usage.products >= catalog.data.usage.maxProducts}
    />
  );
}

function EditorShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-[640px] flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <Link to="/menu" className="inline-flex min-h-11 items-center self-start text-sm font-bold text-link underline-offset-2 hover:underline">
          ← Volver a Mi menú
        </Link>
        <h1 className="m-0 font-display text-[28px] font-extrabold break-words sm:text-[32px]">{title}</h1>
      </div>
      {children}
    </div>
  );
}

function ProductForm({
  product,
  categories,
  atLimit,
}: {
  product: Product | null;
  categories: CategoryWithProducts[];
  atLimit: boolean;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const { data: restaurant } = useMyRestaurant();
  const readOnly = !useAccess().can("menu.edit");
  const createProduct = useCreateProduct();
  const updateProduct = useUpdateProduct();
  const deleteProduct = useDeleteProduct();
  const uploadPhoto = useUploadProductPhoto();
  const [pendingPhoto, setPendingPhoto] = useState<Blob | null>(null);
  const [carried] = useState(() => createdProductState(location.state));
  const [variants, setVariants] = useState<DraftVariant[]>(() => (product?.variants ?? []).map(variantToDraft));
  const [variantErrors, setVariantErrors] = useState<Record<string, VariantFieldErrors>>({});
  const [addonGroupIds, setAddonGroupIds] = useState<string[]>(() => product?.addonGroupIds ?? []);
  const [error, setError] = useState<string | null>(() =>
    carried.photoError ? "Guardamos el producto, pero no pudimos subir la foto. Probá de nuevo." : null,
  );

  useEffect(() => {
    if (location.state) navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [location.state, location.pathname, location.search, navigate]);

  const descriptionId = useId();
  const categoryFieldId = useId();
  const formId = useId();

  const requestedCategory = params.get("category");
  const defaultCategory =
    product?.categoryId ?? categories.find((c) => c.id === requestedCategory)?.id ?? categories[0]?.id ?? "";

  const canCustomize = restaurant ? planLimitsFor(restaurant.plan).variantsAndAddons : false;
  const addonGroupsQuery = useAddonGroups(canCustomize);
  // A product with variants hides its own price (even on Basic where variants are read-only).
  const hasVariants = canCustomize ? variants.length > 0 : (product?.variants.length ?? 0) > 0;

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ProductFormValues>({
    resolver: zodResolver(buildProductFormSchema(hasVariants)),
    defaultValues: {
      name: product?.name ?? "",
      description: product?.description ?? "",
      categoryId: defaultCategory,
      price: product ? formatArs(product.priceCents) : "",
      available: product?.available ?? true,
    },
  });

  const isNew = !product;
  const backToMenu = (categoryId: string) => `/menu?category=${encodeURIComponent(categoryId)}`;
  const backToMenuSaved = (categoryId: string) => navigate(backToMenu(categoryId), { state: PRODUCT_SAVED_STATE });
  const limitMessage = `Llegaste al límite de productos del plan ${planName(restaurant?.plan ?? "basic")}.`;

  const isGone = (cause: unknown) => cause instanceof ApiError && cause.status === 404;
  const leaveGone = () => navigate("/menu", { replace: true, state: PRODUCT_GONE_STATE });

  async function onValid(values: ProductFormValues) {
    setError(null);
    setVariantErrors({});

    let parsedVariants: CreateProductRequest["variants"] = undefined;
    if (canCustomize) {
      const checked = parseDraftVariants(variants);
      if (!checked.ok) {
        setVariantErrors(checked.errors);
        if (checked.formError) setError(checked.formError);
        return;
      }
      parsedVariants = checked.variants;
    }

    const priceCents = hasVariants ? undefined : (parseArsPrice(values.price) as number);

    if (product) {
      const patch: UpdateProductRequest = {
        name: values.name,
        description: values.description,
        categoryId: values.categoryId,
        available: values.available,
        ...(priceCents !== undefined ? { priceCents } : {}),
        ...(canCustomize ? { variants: parsedVariants, addonGroupIds } : {}),
      };
      try {
        await updateProduct.mutateAsync({ id: product.id, ...patch });
      } catch (cause) {
        if (isGone(cause)) return leaveGone();
        setError(
          cause instanceof ApiError && cause.code === "PLAN_FEATURE"
            ? "Tu plan actual no incluye variantes."
            : "No pudimos guardar los cambios. Probá de nuevo.",
        );
        return;
      }
      backToMenuSaved(values.categoryId);
    } else {
      const body: CreateProductRequest = {
        name: values.name,
        description: values.description,
        categoryId: values.categoryId,
        available: values.available,
        ...(priceCents !== undefined ? { priceCents } : {}),
        ...(canCustomize && parsedVariants && parsedVariants.length > 0 ? { variants: parsedVariants } : {}),
        ...(canCustomize && addonGroupIds.length > 0 ? { addonGroupIds } : {}),
      };
      let created: Product;
      try {
        created = await createProduct.mutateAsync(body);
      } catch (cause) {
        setError(
          cause instanceof ApiError && cause.code === "PLAN_LIMIT"
            ? limitMessage
            : "No pudimos crear el producto. Revisá los datos y probá de nuevo.",
        );
        return;
      }
      const photoFailed =
        pendingPhoto !== null && !(await attempt(() => uploadPhoto.mutateAsync({ id: created.id, webp: pendingPhoto })));
      if (photoFailed) {
        const state: CreatedProductState = { photoError: true };
        navigate(`/menu/products/${created.id}`, { replace: true, state });
        return;
      }
      backToMenuSaved(values.categoryId);
    }
  }

  async function onDelete() {
    if (!product || !window.confirm(`¿Eliminar «${product.name}»? No se puede deshacer.`)) return;
    setError(null);
    try {
      await deleteProduct.mutateAsync(product.id);
      navigate(backToMenu(product.categoryId), { replace: true });
    } catch {
      setError("No pudimos eliminar el producto. Probá de nuevo.");
    }
  }

  const busy = isSubmitting || deleteProduct.isPending;

  return (
    <EditorShell title={product?.name ?? "Nuevo producto"}>
      <ReadOnlyFieldset readOnly={readOnly} notice="Solo podés ver el menú." className="flex flex-col gap-5">
        {isNew && atLimit && <Notice tone="error">{limitMessage}</Notice>}
        <form id={formId} noValidate onSubmit={handleSubmit(onValid)} className="flex flex-col gap-5">
          <section className="flex min-w-0 flex-col gap-[18px] rounded-2xl border border-line bg-white p-4 sm:p-6">
            <h2 className="m-0 font-display text-xl font-extrabold">Datos básicos</h2>

            <ProductPhotoUploader
              productId={product?.id}
              imageUrl={product?.imageUrl ?? null}
              pending={pendingPhoto}
              onPendingChange={setPendingPhoto}
            />

            <FormField label="Nombre" autoComplete="off" error={errors.name?.message} {...register("name")} />

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={descriptionId}>Descripción</Label>
              <textarea
                id={descriptionId}
                rows={3}
                className={textareaClass}
                aria-invalid={errors.description ? true : undefined}
                aria-describedby={errors.description ? `${descriptionId}-error` : undefined}
                {...register("description")}
              />
              {errors.description?.message && (
                <p id={`${descriptionId}-error`} className="m-0 text-[13px] text-danger">
                  {errors.description.message}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-4 sm:flex-row">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Label htmlFor={categoryFieldId}>Categoría</Label>
                <select
                  id={categoryFieldId}
                  className="box-border h-12 w-full min-w-0 rounded-xl border border-line bg-white px-3 text-base text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 aria-[invalid=true]:border-danger"
                  aria-invalid={errors.categoryId ? true : undefined}
                  {...register("categoryId")}
                >
                  {categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
                {errors.categoryId?.message && <p className="m-0 text-[13px] text-danger">{errors.categoryId.message}</p>}
              </div>
              {!hasVariants && (
                <div className="min-w-0 flex-1">
                  <FormField
                    label="Precio"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="$ 9.000"
                    error={errors.price?.message}
                    {...register("price")}
                  />
                </div>
              )}
            </div>

            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px]">
              <input type="checkbox" className="m-0 size-5 accent-primary" {...register("available")} />
              Disponible para pedir
            </label>
          </section>
        </form>

        {restaurant && (
          <ProductProSections
            product={product}
            plan={restaurant.plan}
            variants={variants}
            variantErrors={variantErrors}
            onVariantsChange={(next) => {
              setVariants(next);
              setVariantErrors({});
            }}
            addonGroups={addonGroupsQuery.data ?? []}
            addonGroupsLoading={addonGroupsQuery.isLoading}
            selectedAddonGroupIds={addonGroupIds}
            onAddonGroupIdsChange={setAddonGroupIds}
          />
        )}

        {error && <Notice tone="error">{error}</Notice>}

        <div className={cn("flex flex-col-reverse gap-3 sm:flex-row sm:items-center", product ? "sm:justify-between" : "sm:justify-end")}>
          {product && (
            <Button
              type="button"
              variant="ghost"
              className="min-h-12 px-5 text-danger hover:bg-danger/5"
              disabled={busy}
              loading={deleteProduct.isPending}
              onClick={onDelete}
            >
              Eliminar producto
            </Button>
          )}
          <div className="flex flex-col-reverse gap-3 sm:flex-row">
            <Button type="button" variant="outline" className="px-[22px]" disabled={busy} onClick={() => navigate(backToMenu(defaultCategory))}>
              Cancelar
            </Button>
            <Button type="submit" form={formId} className="min-h-12 w-full rounded-xl px-[26px] text-[15px] sm:w-auto" disabled={busy || (isNew && atLimit)} loading={isSubmitting}>
              Guardar
            </Button>
          </div>
        </div>
      </ReadOnlyFieldset>
    </EditorShell>
  );
}
