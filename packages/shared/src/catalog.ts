import { z } from "zod";

export const CATEGORY_NAME_MAX_LENGTH = 40;
export const PRODUCT_NAME_MAX_LENGTH = 80;
export const PRODUCT_DESCRIPTION_MAX_LENGTH = 300;
/** Highest accepted price: $999.999,99 (in cents). */
export const PRICE_MAX_CENTS = 99_999_999;
export const VARIANT_NAME_MAX_LENGTH = 40;
export const VARIANTS_MAX_PER_PRODUCT = 20;

export const CATALOG_MESSAGES = {
  categoryNameRequired: "Ingresá el nombre de la categoría",
  categoryNameTooLong: `El nombre puede tener hasta ${CATEGORY_NAME_MAX_LENGTH} caracteres`,
  categoryNameTaken: "Ya tenés una categoría con ese nombre",
  categoryNotEmpty: "Primero mové o eliminá los productos de esta categoría",
  categoryRequired: "Elegí una categoría",
  productNameRequired: "Ingresá el nombre del producto",
  productNameTooLong: `El nombre puede tener hasta ${PRODUCT_NAME_MAX_LENGTH} caracteres`,
  descriptionTooLong: `La descripción puede tener hasta ${PRODUCT_DESCRIPTION_MAX_LENGTH} caracteres`,
  priceRequired: "Ingresá el precio",
  priceInvalid: "Precio inválido. Usá el formato 9.000 o 9.000,50 (hasta $999.999,99).",
  variantNameRequired: "Ingresá el nombre de la variante",
  variantNameTooLong: `El nombre puede tener hasta ${VARIANT_NAME_MAX_LENGTH} caracteres`,
  variantNameTaken: "Ya hay una variante con ese nombre en este producto",
  variantPriceInvalid: "El precio debe ser mayor a $0 (hasta $999.999,99).",
  variantCostInvalid: "Costo inválido. Usá $0 o más (hasta $999.999,99).",
  variantsTooMany: `Podés cargar hasta ${VARIANTS_MAX_PER_PRODUCT} variantes por producto`,
} as const;

export const categoryNameSchema = z
  .string()
  .trim()
  .min(1, CATALOG_MESSAGES.categoryNameRequired)
  .max(CATEGORY_NAME_MAX_LENGTH, CATALOG_MESSAGES.categoryNameTooLong);

/** Body of `POST /api/categories` and `PATCH /api/categories/:id`. */
export const categoryInputSchema = z.object({ name: categoryNameSchema });

export type CategoryInput = z.infer<typeof categoryInputSchema>;

/** Body of `PUT /api/categories/:id/featured`. */
export const featuredCategorySchema = z.object({ featured: z.boolean() });

export type FeaturedCategoryInput = z.infer<typeof featuredCategorySchema>;

/** Lowercase key used to detect duplicated variant names inside a product. */
export const variantNameKey = (name: string) => name.trim().toLowerCase();

export const productVariantInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z
    .string()
    .trim()
    .min(1, CATALOG_MESSAGES.variantNameRequired)
    .max(VARIANT_NAME_MAX_LENGTH, CATALOG_MESSAGES.variantNameTooLong),
  priceCents: z
    .number(CATALOG_MESSAGES.variantPriceInvalid)
    .int(CATALOG_MESSAGES.variantPriceInvalid)
    .min(1, CATALOG_MESSAGES.variantPriceInvalid)
    .max(PRICE_MAX_CENTS, CATALOG_MESSAGES.variantPriceInvalid),
  costCents: z
    .number(CATALOG_MESSAGES.variantCostInvalid)
    .int(CATALOG_MESSAGES.variantCostInvalid)
    .min(0, CATALOG_MESSAGES.variantCostInvalid)
    .max(PRICE_MAX_CENTS, CATALOG_MESSAGES.variantCostInvalid)
    .nullable()
    .optional()
    .default(null),
  visible: z.boolean().default(true),
  available: z.boolean().default(true),
});

export type ProductVariantInput = z.infer<typeof productVariantInputSchema>;

export const productVariantsSchema = z
  .array(productVariantInputSchema)
  .max(VARIANTS_MAX_PER_PRODUCT, CATALOG_MESSAGES.variantsTooMany)
  .superRefine((variants, ctx) => {
    const seen = new Set<string>();
    variants.forEach((variant, index) => {
      const key = variantNameKey(variant.name);
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          message: CATALOG_MESSAGES.variantNameTaken,
          path: [index, "name"],
        });
      }
      seen.add(key);
    });
  });

/** Variant as returned by the admin API. */
export interface ProductVariant {
  id: string;
  name: string;
  priceCents: number;
  costCents: number | null;
  visible: boolean;
  available: boolean;
  position: number;
}

const productFields = {
  categoryId: z.string().min(1, CATALOG_MESSAGES.categoryRequired),
  name: z
    .string()
    .trim()
    .min(1, CATALOG_MESSAGES.productNameRequired)
    .max(PRODUCT_NAME_MAX_LENGTH, CATALOG_MESSAGES.productNameTooLong),
  description: z.string().trim().max(PRODUCT_DESCRIPTION_MAX_LENGTH, CATALOG_MESSAGES.descriptionTooLong),
  priceCents: z
    .number()
    .int(CATALOG_MESSAGES.priceInvalid)
    .min(0, CATALOG_MESSAGES.priceInvalid)
    .max(PRICE_MAX_CENTS, CATALOG_MESSAGES.priceInvalid),
  available: z.boolean(),
};

export const ADDON_GROUPS_MAX_PER_PRODUCT = 20;

const productAddonGroupIdsSchema = z
  .array(z.string().min(1))
  .transform((ids) => [...new Set(ids)])
  .refine(
    (ids) => ids.length <= ADDON_GROUPS_MAX_PER_PRODUCT,
    `Podés asignar hasta ${ADDON_GROUPS_MAX_PER_PRODUCT} grupos por producto`,
  );

/** Body of `POST /api/products`. */
export const createProductSchema = z
  .object({
    ...productFields,
    description: productFields.description.default(""),
    priceCents: productFields.priceCents.optional(),
    available: productFields.available.default(true),
    variants: productVariantsSchema.optional().default([]),
    addonGroupIds: productAddonGroupIdsSchema.optional().default([]),
  })
  .superRefine((value, ctx) => {
    if (value.variants.length === 0 && value.priceCents === undefined) {
      ctx.addIssue({
        code: "custom",
        message: CATALOG_MESSAGES.priceRequired,
        path: ["priceCents"],
      });
    }
  })
  .transform((value) => ({
    ...value,
    priceCents: value.priceCents ?? 0,
  }));

/** Body of `PATCH /api/products/:id`: any subset of the create fields. */
export const updateProductSchema = z.object({
  categoryId: productFields.categoryId.optional(),
  name: productFields.name.optional(),
  description: productFields.description.optional(),
  priceCents: productFields.priceCents.optional(),
  available: productFields.available.optional(),
  variants: productVariantsSchema.optional(),
  addonGroupIds: productAddonGroupIdsSchema.optional(),
});

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type CreateProductRequest = z.input<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type UpdateProductRequest = z.input<typeof updateProductSchema>;

/** Body of the reorder endpoints: the full ordered list of ids, each exactly once. */
export const reorderSchema = z.object({
  ids: z
    .array(z.string().min(1))
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, "ids must be unique"),
});

export type ReorderInput = z.infer<typeof reorderSchema>;

/** Margin thresholds: < 30% low, >= 60% optimal, between is medium. */
export type MarginLevel = "low" | "medium" | "optimal";

export interface MarginInfo {
  percent: number;
  level: MarginLevel;
  label: string;
}

/** Profit margin `(price - cost) / price` when cost is set and price > 0. */
export function computeMargin(priceCents: number, costCents: number | null | undefined): MarginInfo | null {
  if (costCents == null || priceCents <= 0) return null;
  const percent = ((priceCents - costCents) / priceCents) * 100;
  if (percent < 30) return { percent, level: "low", label: "Margen bajo" };
  if (percent >= 60) return { percent, level: "optimal", label: "Margen óptimo" };
  return { percent, level: "medium", label: "Margen medio" };
}

/** Formats margin percent with one decimal and comma separator: `71.42` -> `"71,4%"`. */
export function formatMarginPercent(percent: number): string {
  const rounded = Math.round(percent * 10) / 10;
  return `${rounded.toFixed(1).replace(".", ",")}%`;
}

/**
 * Price stored in `products.price_cents` when a product has variants: cheapest visible & available
 * variant, falling back to cheapest visible, then cheapest overall.
 */
export function cheapestVisibleVariantPriceCents(
  variants: readonly Pick<ProductVariant, "priceCents" | "visible" | "available">[],
): number | null {
  if (variants.length === 0) return null;
  const visibleAvailable = variants.filter((v) => v.visible && v.available);
  if (visibleAvailable.length > 0) return Math.min(...visibleAvailable.map((v) => v.priceCents));
  const visible = variants.filter((v) => v.visible);
  if (visible.length > 0) return Math.min(...visible.map((v) => v.priceCents));
  return Math.min(...variants.map((v) => v.priceCents));
}

/** Order item display name: `"CHEESE CO · Doble"` when a variant was chosen, else `"CHEESE CO"`. */
export function formatOrderItemName(productName: string, variantName?: string | null): string {
  return variantName ? `${productName} · ${variantName}` : productName;
}

/** Product as returned by the API (dates as ISO strings). */
export interface Product {
  id: string;
  categoryId: string;
  name: string;
  description: string;
  /** Price in ARS cents (integer). Mirrors cheapest visible variant when `variants.length > 0`. */
  priceCents: number;
  /** Public path of the photo (served by `GET /api/media/*`), or `null`. */
  imageUrl: string | null;
  /** `false` means "Agotado" (sold out). */
  available: boolean;
  /** Product variants in display order (empty when single-price). */
  variants: ProductVariant[];
  /** Assigned addon group ids in display order (empty when none). */
  addonGroupIds: string[];
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface Category {
  id: string;
  name: string;
  position: number;
  /** Whether this is the restaurant's featured category (at most one). */
  featured: boolean;
}

export interface CategoryWithProducts extends Category {
  products: Product[];
}

export interface CatalogUsage {
  /** Products the restaurant has now. */
  products: number;
  /** Plan limit, or `null` when unlimited. */
  maxProducts: number | null;
  productPhotos: boolean;
}

/** Response of `GET /api/categories`. */
export interface Catalog {
  categories: CategoryWithProducts[];
  usage: CatalogUsage;
}

const PRICE_PATTERN = /^(\d+|\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/;

/**
 * Reads an Argentine price as typed by a person and returns it in cents, or `null` when it is not
 * a valid price. Accepts `$` and spaces anywhere, `.` as thousands separator (in groups of three)
 * and `,` with up to 2 decimals: `9.000`, `9000`, `9.000,50` and `$ 9.000` are all valid.
 * Negative values and anything above $999.999,99 return `null`.
 */
export function parseArsPrice(input: string): number | null {
  const compact = input.replace(/[$\s]/g, "");
  const match = PRICE_PATTERN.exec(compact);
  if (!match?.[1]) return null;
  const integer = match[1].replace(/\./g, "");
  // Longer strings would lose precision as numbers, and are over the limit anyway.
  if (integer.length > 9) return null;
  const cents = Number(integer) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents <= PRICE_MAX_CENTS ? cents : null;
}

/** Formats cents as an Argentine price: `900000` -> `$9.000`, `900050` -> `$9.000,50`. */
export function formatArs(cents: number): string {
  // A negative amount (a transfer total with more expenses than sales) reads "−$1.000", not "$-1.000".
  if (cents < 0) return `−${formatArs(-cents)}`;
  const integer = Math.floor(cents / 100);
  const decimals = cents % 100;
  const grouped = String(integer).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return decimals ? `$${grouped},${String(decimals).padStart(2, "0")}` : `$${grouped}`;
}
