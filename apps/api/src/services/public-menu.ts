import {
  DEFAULT_COLORS,
  DEFAULT_SETTINGS,
  checkSlug,
  hasCoordinates,
  localDateKey,
  localMonthStartMs,
  planLimitsFor,
  type PublicAddonGroup,
  type PublicMenu,
  type PublicMenuCategory,
  type PublicMenuPaused,
  type PublicMenuPaymentMethod,
  type PublicMenuProduct,
} from "@menucito/shared";
import type { AddonRow, ProductRow, ProductVariantRow } from "../db/schema";
import { createAddonGroupsRepository, type AddonGroupsRepository } from "../repositories/addon-groups";
import { createCategoriesRepository, type CategoriesRepository } from "../repositories/categories";
import { createCouponsRepository, type CouponsRepository } from "../repositories/coupons";
import { createDeliveryRepository, type DeliveryRepository } from "../repositories/delivery";
import { createHoursRepository, type HoursRepository } from "../repositories/hours";
import { createOrdersRepository, type OrdersRepository } from "../repositories/orders";
import { createProductsRepository, type ProductsRepository } from "../repositories/products";
import { createRestaurantsRepository, type RestaurantsRepository } from "../repositories/restaurants";
import { createSettingsRepository, type SettingsRepository } from "../repositories/settings";
import { createVariantsRepository, type VariantsRepository } from "../repositories/variants";
import { DomainError } from "./errors";

/** No restaurant is published under that slug. Same code as the owner-side 404, public wording. */
export class MenuNotFoundError extends DomainError {
  readonly code = "RESTAURANT_NOT_FOUND";
  constructor() {
    super("Menu not found");
  }
}

export interface PublicMenuDependencies {
  restaurants: RestaurantsRepository;
  categories: CategoriesRepository;
  products: ProductsRepository;
  variants: VariantsRepository;
  addonGroups?: AddonGroupsRepository;
  settings: SettingsRepository;
  delivery: DeliveryRepository;
  hours: HoursRepository;
  /** Counts this month's online orders for the plan cap (spec 25); without it the cap is never reported. */
  orders?: Pick<OrdersRepository, "countOnlineSince">;
  /** Checks whether the locale has at least one active coupon (spec 28a); without it `hasCoupons` is false. */
  coupons?: Pick<CouponsRepository, "hasAnyActiveCouponForRestaurant">;
  now?: () => Date;
}

function toPublicProduct(
  row: ProductRow,
  allVariants: readonly ProductVariantRow[],
  addonGroupIds: readonly string[],
): PublicMenuProduct {
  const hasVariants = allVariants.length > 0;
  const visibleVariants = allVariants.filter((variant) => variant.visible);
  // If a product has variants and all visible ones are sold out (or hidden), it appears sold out.
  const available = row.available && (!hasVariants || visibleVariants.some((variant) => variant.available));
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    priceCents: row.priceCents,
    imageUrl: row.imageUrl,
    available,
    variants: visibleVariants.map((variant) => ({
      id: variant.id,
      name: variant.name,
      priceCents: variant.priceCents,
      available: variant.available,
    })),
    addonGroupIds: [...addonGroupIds],
  };
}

/**
 * The diner-facing menu of a restaurant, looked up by its public slug. Read only and independent of
 * the restaurant status. Products with existing variants remain sellable even after a downgrade to
 * Basic (spec 23a), while addon groups are hidden on Basic (spec 23b). Only whitelisted fields are
 * mapped, so internal fields like `costCents` never leak.
 */
export function createPublicMenuService({
  restaurants,
  categories,
  products,
  variants,
  addonGroups,
  settings,
  delivery,
  hours,
  orders,
  coupons,
  now = () => new Date(),
}: PublicMenuDependencies) {
  return {
    /** Throws `MenuNotFoundError` for a malformed, reserved or unknown slug. A paused locale answers who it is, no menu. */
    async getBySlug(slug: string): Promise<PublicMenu | PublicMenuPaused> {
      // Malformed and reserved slugs cannot exist, so skip the database.
      if (checkSlug(slug)) throw new MenuNotFoundError();
      const restaurant = await restaurants.findBySlug(slug);
      if (!restaurant) throw new MenuNotFoundError();
      if (restaurant.pausedAt) return { paused: true, name: restaurant.name, logoUrl: restaurant.logoUrl };

      const withAddons = planLimitsFor(restaurant.plan).variantsAndAddons && Boolean(addonGroups);
      const [categoryRows, productRows, variantRows, groupRows, addonRows, assignmentRows, storeSettingsRaw, location, hourSlots] =
        await Promise.all([
          categories.list(restaurant.id),
          products.list(restaurant.id),
          variants.listByRestaurant(restaurant.id),
          withAddons ? addonGroups!.listGroups(restaurant.id) : Promise.resolve([]),
          withAddons ? addonGroups!.listAddonsByRestaurant(restaurant.id) : Promise.resolve([]),
          withAddons ? addonGroups!.listAssignmentsByRestaurant(restaurant.id) : Promise.resolve([]),
          settings.findSettings(restaurant.id),
          delivery.findLocation(restaurant.id),
          hours.listSlots(restaurant.id),
        ]);

      if (!storeSettingsRaw) {
        console.warn(`[public-menu] restaurant ${restaurant.id} missing settings row, using safe defaults`);
      }
      const storeSettings = storeSettingsRaw ?? DEFAULT_SETTINGS;

      const addonsByGroup = new Map<string, AddonRow[]>();
      for (const row of addonRows) {
        const list = addonsByGroup.get(row.groupId) ?? [];
        list.push(row);
        addonsByGroup.set(row.groupId, list);
      }

      // Publish only visible groups that have at least one visible and available addon (spec 23b).
      const publicAddonGroups: PublicAddonGroup[] = [];
      const publishedGroupOrder = new Map<string, number>();
      for (const group of groupRows) {
        if (!group.visible) continue;
        const visibleAddons = (addonsByGroup.get(group.id) ?? []).filter((a) => a.visible);
        if (!visibleAddons.some((a) => a.available)) continue;
        publishedGroupOrder.set(group.id, publicAddonGroups.length);
        publicAddonGroups.push({
          id: group.id,
          title: group.title,
          required: group.required,
          minQty: group.minQty,
          maxQty: group.maxQty,
          addons: visibleAddons.map((a) => ({
            id: a.id,
            name: a.name,
            priceCents: a.priceCents,
            maxQty: a.maxQty,
            available: a.available,
          })),
        });
      }

      const groupsByProduct = new Map<string, string[]>();
      for (const link of assignmentRows) {
        if (!publishedGroupOrder.has(link.groupId)) continue;
        const list = groupsByProduct.get(link.productId) ?? [];
        list.push(link.groupId);
        groupsByProduct.set(link.productId, list);
      }
      for (const list of groupsByProduct.values()) {
        list.sort((a, b) => (publishedGroupOrder.get(a) ?? 0) - (publishedGroupOrder.get(b) ?? 0));
      }

      const variantsByProduct = new Map<string, ProductVariantRow[]>();
      for (const row of variantRows) {
        const list = variantsByProduct.get(row.productId) ?? [];
        list.push(row);
        variantsByProduct.set(row.productId, list);
      }

      const byCategory = new Map<string, PublicMenuProduct[]>();
      for (const row of productRows) {
        const list = byCategory.get(row.categoryId) ?? [];
        list.push(toPublicProduct(row, variantsByProduct.get(row.id) ?? [], groupsByProduct.get(row.id) ?? []));
        byCategory.set(row.categoryId, list);
      }

      // The featured category is published apart (and only when it has products), never in `categories`.
      let featured: PublicMenuCategory | null = null;
      const menuCategories: PublicMenuCategory[] = [];
      for (const category of categoryRows) {
        const list = byCategory.get(category.id);
        if (category.isFeatured) {
          if (list?.length) featured = { name: category.name, products: list };
        } else if (list?.length) {
          menuCategories.push({ name: category.name, products: list });
        }
      }

      // Saved colors stay dormant (not deleted) on a plan without custom colors.
      const limits = planLimitsFor(restaurant.plan);
      const customColors = limits.customColors;
      const ordersLimitReached =
        limits.maxMonthlyOrders !== null && orders !== undefined
          ? (await orders.countOnlineSince(restaurant.id, new Date(localMonthStartMs(now().getTime())))) >= limits.maxMonthlyOrders
          : false;

      // Split needs both cash and transfer enabled; a stored split without them is never published.
      const cashEnabled = storeSettings.paymentMethods.some((pm) => pm.method === "cash" && pm.enabled);
      const transferEnabled = storeSettings.paymentMethods.some((pm) => pm.method === "transfer" && pm.enabled);
      const enabledPaymentMethods: PublicMenuPaymentMethod[] = storeSettings.paymentMethods
        .filter((pm) => pm.enabled && (pm.method !== "split" || (cashEnabled && transferEnabled)))
        .map((pm) => ({
          method: pm.method,
          alias: pm.method === "transfer" ? pm.alias : null,
          holderName: pm.method === "transfer" ? pm.holderName : null,
        }));

      // Zones need the store's coordinates; a store without them keeps the flat price. The zones
      // themselves are never published: the diner only gets quotes. Zones stay saved but quote as flat on a
      // plan without them (spec 25).
      const zonesLocation =
        restaurant.delivery && limits.deliveryZones && location?.deliveryMode === "zones" && hasCoordinates(location)
          ? { lat: location.lat, lng: location.lng }
          : null;

      const hasCoupons =
        limits.coupons && coupons
          ? await coupons.hasAnyActiveCouponForRestaurant(restaurant.accountId, restaurant.id, localDateKey(now().getTime()))
          : false;

      return {
        restaurant: {
          name: restaurant.name,
          slug: restaurant.slug,
          whatsapp: ordersLimitReached ? restaurant.whatsapp : null,
          logoUrl: restaurant.logoUrl,
          delivery: restaurant.delivery,
          takeaway: restaurant.takeaway,
          coverUrl: restaurant.coverUrl,
          description: restaurant.description,
          colors: {
            background: (customColors && restaurant.bgColor) || DEFAULT_COLORS.background,
            primary: (customColors && restaurant.primaryColor) || DEFAULT_COLORS.primary,
          },
          acceptingOrders: storeSettings.acceptingOrders,
          hours: hourSlots,
          acceptOrdersOutsideHours: storeSettings.acceptOrdersOutsideHours,
          minOrderCents: storeSettings.minOrderCents,
          shippingCents: storeSettings.shippingCents,
          deliveryMode: zonesLocation ? "zones" : "flat",
          location: zonesLocation,
          paymentMethods: enabledPaymentMethods,
          addonGroups: publicAddonGroups,
        },
        featured,
        categories: menuCategories,
        ordersLimitReached,
        poweredByBadge: limits.poweredByBadge,
        hasCoupons,
      };
    },
  };
}

export type PublicMenuService = ReturnType<typeof createPublicMenuService>;

/** Wires the service with its D1-backed repositories. */
export function publicMenuServiceFor(db: D1Database): PublicMenuService {
  return createPublicMenuService({
    restaurants: createRestaurantsRepository(db),
    categories: createCategoriesRepository(db),
    products: createProductsRepository(db),
    variants: createVariantsRepository(db),
    addonGroups: createAddonGroupsRepository(db),
    settings: createSettingsRepository(db),
    delivery: createDeliveryRepository(db),
    hours: createHoursRepository(db),
    orders: createOrdersRepository(db),
    coupons: createCouponsRepository(db),
  });
}
