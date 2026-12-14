import {
  CATALOG_MESSAGES,
  VARIANT_NAME_MAX_LENGTH,
  VARIANTS_MAX_PER_PRODUCT,
  formatArs,
  parseArsPrice,
  variantNameKey,
  type ProductVariant,
  type ProductVariantInput,
} from "@menucito/shared";

/** Editable draft row of one variant in `ProductEditorPage`. */
export interface DraftVariant {
  key: string;
  id?: string;
  name: string;
  price: string;
  cost: string;
  visible: boolean;
  /** `true` means "Disponible" (checkbox in UI is "Agotado" = `!available`). */
  available: boolean;
}

export interface VariantFieldErrors {
  name?: string;
  price?: string;
  cost?: string;
}

export function variantToDraft(variant: ProductVariant): DraftVariant {
  return {
    key: variant.id,
    id: variant.id,
    name: variant.name,
    price: formatArs(variant.priceCents),
    cost: variant.costCents !== null ? formatArs(variant.costCents) : "",
    visible: variant.visible,
    available: variant.available,
  };
}

export function emptyDraftVariant(): DraftVariant {
  return {
    key: crypto.randomUUID(),
    name: "",
    price: "",
    cost: "",
    visible: true,
    available: true,
  };
}

/**
 * Validates every draft variant and returns either the API payload or per-row errors.
 * Mirrors `productVariantsSchema` in `@menucito/shared`.
 */
export function parseDraftVariants(
  draft: readonly DraftVariant[],
): { ok: true; variants: ProductVariantInput[] } | { ok: false; errors: Record<string, VariantFieldErrors>; formError?: string } {
  if (draft.length > VARIANTS_MAX_PER_PRODUCT) {
    return { ok: false, errors: {}, formError: CATALOG_MESSAGES.variantsTooMany };
  }

  const errors: Record<string, VariantFieldErrors> = {};
  const seen = new Set<string>();
  const variants: ProductVariantInput[] = [];

  for (const row of draft) {
    const rowErr: VariantFieldErrors = {};
    const name = row.name.trim();
    if (!name) {
      rowErr.name = CATALOG_MESSAGES.variantNameRequired;
    } else if (name.length > VARIANT_NAME_MAX_LENGTH) {
      rowErr.name = CATALOG_MESSAGES.variantNameTooLong;
    } else {
      const k = variantNameKey(name);
      if (seen.has(k)) rowErr.name = CATALOG_MESSAGES.variantNameTaken;
      seen.add(k);
    }

    const priceCents = parseArsPrice(row.price);
    if (priceCents === null || priceCents <= 0) {
      rowErr.price = CATALOG_MESSAGES.variantPriceInvalid;
    }

    let costCents: number | null = null;
    if (row.cost.trim() !== "") {
      const parsedCost = parseArsPrice(row.cost);
      if (parsedCost === null) {
        rowErr.cost = CATALOG_MESSAGES.variantCostInvalid;
      } else {
        costCents = parsedCost;
      }
    }

    if (Object.keys(rowErr).length > 0) {
      errors[row.key] = rowErr;
    } else {
      variants.push({
        ...(row.id ? { id: row.id } : {}),
        name,
        priceCents: priceCents!,
        costCents,
        visible: row.visible,
        available: row.available,
      });
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, variants };
}
