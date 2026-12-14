import {
  ADDON_GROUPS_MAX_PER_PRODUCT,
  ADDON_GROUPS_MAX_PER_RESTAURANT,
  ADDON_GROUP_TITLE_MAX_LENGTH,
  ADDONS_MESSAGES,
  addonGroupTitleKey,
  planLimitsFor,
  type Addon,
  type AddonGroup,
  type AddonGroupInput,
  type AddonInput,
  type PlanLimits,
  type ReorderAddonGroupsInput,
} from "@menucito/shared";
import type { AddonGroupRow, AddonRow } from "../db/schema";
import {
  ADDON_GROUP_TITLE_UNIQUE_INDEX,
  createAddonGroupsRepository,
  type AddonGroupsRepository,
} from "../repositories/addon-groups";
import { UniqueViolationError } from "../repositories/errors";
import { createProductsRepository, type ProductsRepository } from "../repositories/products";
import { createRestaurantsRepository, type RestaurantsRepository } from "../repositories/restaurants";
import { ProductNotFoundError } from "./catalog";
import {
  AddonGroupNotFoundError,
  AddonGroupTitleTakenError,
  PlanFeatureError,
  RestaurantNotFoundError,
  ValidationError,
} from "./errors";

function toAddon(row: AddonRow): Addon {
  return {
    id: row.id,
    name: row.name,
    priceCents: row.priceCents,
    costCents: row.costCents,
    maxQty: row.maxQty,
    visible: row.visible,
    available: row.available,
    position: row.position,
  };
}

function toAddonGroup(row: AddonGroupRow, addonRows: readonly AddonRow[], productIds: readonly string[]): AddonGroup {
  return {
    id: row.id,
    title: row.title,
    required: row.required,
    minQty: row.minQty,
    maxQty: row.maxQty,
    visible: row.visible,
    position: row.position,
    addons: addonRows.map(toAddon),
    productIds: [...productIds],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function nextDuplicateTitle(baseTitle: string, taken: ReadonlySet<string>): string {
  const clean = baseTitle.trim();
  const firstSuffix = " (copia)";
  const first = `${clean.slice(0, Math.max(1, ADDON_GROUP_TITLE_MAX_LENGTH - firstSuffix.length)).trimEnd()}${firstSuffix}`;
  if (!taken.has(addonGroupTitleKey(first))) return first;
  let n = 2;
  while (true) {
    const suffix = ` (copia ${n})`;
    const candidate = `${clean.slice(0, Math.max(1, ADDON_GROUP_TITLE_MAX_LENGTH - suffix.length)).trimEnd()}${suffix}`;
    if (!taken.has(addonGroupTitleKey(candidate))) return candidate;
    n += 1;
  }
}

function buildAddonRows(groupId: string, list: readonly AddonInput[], existingIds: ReadonlySet<string>, generateId: () => string) {
  const used = new Set<string>();
  return list.map((addon, position) => {
    const id = addon.id && existingIds.has(addon.id) && !used.has(addon.id) ? addon.id : generateId();
    used.add(id);
    return {
      id,
      groupId,
      name: addon.name,
      priceCents: addon.priceCents,
      costCents: addon.costCents ?? null,
      maxQty: addon.maxQty,
      visible: addon.visible,
      available: addon.available,
      position,
    };
  });
}

export interface AddonGroupsDependencies {
  restaurants: RestaurantsRepository;
  products: ProductsRepository;
  addonGroups: AddonGroupsRepository;
  limitsFor?: (plan: string) => PlanLimits;
  now?: () => Date;
  generateId?: () => string;
}

export function createAddonGroupsService({
  restaurants,
  products,
  addonGroups,
  limitsFor = planLimitsFor,
  now = () => new Date(),
  generateId = () => crypto.randomUUID(),
}: AddonGroupsDependencies) {
  async function restaurantOf(restaurantId: string) {
    const restaurant = await restaurants.findById(restaurantId);
    if (!restaurant) throw new RestaurantNotFoundError();
    return restaurant;
  }

  async function requireProFeature(restaurantId: string) {
    const restaurant = await restaurantOf(restaurantId);
    if (!limitsFor(restaurant.plan).variantsAndAddons) {
      throw new PlanFeatureError("Los grupos de adicionales están incluidos en el plan Pro");
    }
    return restaurant;
  }

  function translateTitleTaken(error: unknown): never {
    if (error instanceof UniqueViolationError && error.column === ADDON_GROUP_TITLE_UNIQUE_INDEX) {
      throw new AddonGroupTitleTakenError();
    }
    throw error;
  }

  async function assertProductsValid(
    restaurantId: string,
    productIds: readonly string[],
    excludeGroupId?: string,
  ): Promise<void> {
    if (productIds.length === 0) return;
    const [allProducts, allAssignments] = await Promise.all([
      products.list(restaurantId),
      addonGroups.listAssignmentsByRestaurant(restaurantId),
    ]);
    const owned = new Set(allProducts.map((p) => p.id));
    for (const pid of productIds) {
      if (!owned.has(pid)) throw new ProductNotFoundError();
    }
    const countByProduct = new Map<string, number>();
    for (const link of allAssignments) {
      if (link.groupId === excludeGroupId) continue;
      countByProduct.set(link.productId, (countByProduct.get(link.productId) ?? 0) + 1);
    }
    for (const pid of productIds) {
      if ((countByProduct.get(pid) ?? 0) + 1 > ADDON_GROUPS_MAX_PER_PRODUCT) {
        throw new ValidationError(ADDONS_MESSAGES.productGroupsTooMany);
      }
    }
  }

  async function hydrateGroup(group: AddonGroupRow): Promise<AddonGroup> {
    const [addonRows, links] = await Promise.all([
      addonGroups.listAddonsByGroup(group.id),
      addonGroups.listAssignmentsByGroup(group.id),
    ]);
    return toAddonGroup(
      group,
      addonRows,
      links.map((l) => l.productId),
    );
  }

  return {
    async list(restaurantId: string): Promise<AddonGroup[]> {
      const restaurant = await restaurantOf(restaurantId);
      const [groups, allAddons, allLinks] = await Promise.all([
        addonGroups.listGroups(restaurant.id),
        addonGroups.listAddonsByRestaurant(restaurant.id),
        addonGroups.listAssignmentsByRestaurant(restaurant.id),
      ]);
      const addonsByGroup = new Map<string, AddonRow[]>();
      for (const row of allAddons) {
        const list = addonsByGroup.get(row.groupId) ?? [];
        list.push(row);
        addonsByGroup.set(row.groupId, list);
      }
      const productsByGroup = new Map<string, string[]>();
      for (const link of allLinks) {
        const list = productsByGroup.get(link.groupId) ?? [];
        list.push(link.productId);
        productsByGroup.set(link.groupId, list);
      }
      return groups.map((group) =>
        toAddonGroup(group, addonsByGroup.get(group.id) ?? [], productsByGroup.get(group.id) ?? []),
      );
    },

    async create(restaurantId: string, input: AddonGroupInput): Promise<AddonGroup> {
      const restaurant = await requireProFeature(restaurantId);
      const existingGroups = await addonGroups.listGroups(restaurant.id);
      if (existingGroups.length >= ADDON_GROUPS_MAX_PER_RESTAURANT) {
        throw new ValidationError(ADDONS_MESSAGES.groupsTooMany);
      }
      const wantedKey = addonGroupTitleKey(input.title);
      if (existingGroups.some((g) => addonGroupTitleKey(g.title) === wantedKey)) {
        throw new AddonGroupTitleTakenError();
      }
      await assertProductsValid(restaurant.id, input.productIds);

      const at = now();
      const id = generateId();
      const position = ((await addonGroups.maxPosition(restaurant.id, input.required)) ?? -1) + 1;
      const addonRows = buildAddonRows(id, input.addons, new Set(), generateId);
      await addonGroups
        .insertGroupWithChildren(
          {
            id,
            restaurantId: restaurant.id,
            title: input.title,
            required: input.required,
            minQty: input.minQty,
            maxQty: input.maxQty,
            visible: input.visible,
            position,
            createdAt: at,
            updatedAt: at,
          },
          addonRows,
          input.productIds,
        )
        .catch(translateTitleTaken);

      const created = await addonGroups.findGroup(restaurant.id, id);
      if (!created) throw new AddonGroupNotFoundError();
      return hydrateGroup(created);
    },

    async update(restaurantId: string, id: string, input: AddonGroupInput): Promise<AddonGroup> {
      const restaurant = await requireProFeature(restaurantId);
      const current = await addonGroups.findGroup(restaurant.id, id);
      if (!current) throw new AddonGroupNotFoundError();
      const existingGroups = await addonGroups.listGroups(restaurant.id);
      const wantedKey = addonGroupTitleKey(input.title);
      if (existingGroups.some((g) => g.id !== id && addonGroupTitleKey(g.title) === wantedKey)) {
        throw new AddonGroupTitleTakenError();
      }
      await assertProductsValid(restaurant.id, input.productIds, id);

      const position =
        input.required !== current.required
          ? ((await addonGroups.maxPosition(restaurant.id, input.required)) ?? -1) + 1
          : current.position;
      const existingAddons = await addonGroups.listAddonsByGroup(id);
      const addonRows = buildAddonRows(id, input.addons, new Set(existingAddons.map((a) => a.id)), generateId);

      await addonGroups
        .replaceGroupWithChildren(
          restaurant.id,
          id,
          {
            title: input.title,
            required: input.required,
            minQty: input.minQty,
            maxQty: input.maxQty,
            visible: input.visible,
            position,
            updatedAt: now(),
          },
          addonRows,
          input.productIds,
        )
        .catch(translateTitleTaken);

      const updated = await addonGroups.findGroup(restaurant.id, id);
      if (!updated) throw new AddonGroupNotFoundError();
      return hydrateGroup(updated);
    },

    async duplicate(restaurantId: string, id: string): Promise<AddonGroup> {
      const restaurant = await requireProFeature(restaurantId);
      const current = await addonGroups.findGroup(restaurant.id, id);
      if (!current) throw new AddonGroupNotFoundError();

      const all = await addonGroups.listGroups(restaurant.id);
      if (all.length >= ADDON_GROUPS_MAX_PER_RESTAURANT) {
        throw new ValidationError(ADDONS_MESSAGES.groupsTooMany);
      }
      const taken = new Set(all.map((g) => addonGroupTitleKey(g.title)));
      const title = nextDuplicateTitle(current.title, taken);
      const existingAddons = await addonGroups.listAddonsByGroup(id);
      const newId = generateId();
      const position = ((await addonGroups.maxPosition(restaurant.id, current.required)) ?? -1) + 1;
      const at = now();

      await addonGroups
        .insertGroupWithChildren(
          {
            id: newId,
            restaurantId: restaurant.id,
            title,
            required: current.required,
            minQty: current.minQty,
            maxQty: current.maxQty,
            visible: current.visible,
            position,
            createdAt: at,
            updatedAt: at,
          },
          existingAddons.map((addon, idx) => ({
            id: generateId(),
            groupId: newId,
            name: addon.name,
            priceCents: addon.priceCents,
            costCents: addon.costCents,
            maxQty: addon.maxQty,
            visible: addon.visible,
            available: addon.available,
            position: idx,
          })),
          [], // Duplicate has no product assignments (spec 23b).
        )
        .catch(translateTitleTaken);

      const created = await addonGroups.findGroup(restaurant.id, newId);
      if (!created) throw new AddonGroupNotFoundError();
      return hydrateGroup(created);
    },

    async setVisible(restaurantId: string, id: string, visible: boolean): Promise<AddonGroup> {
      const restaurant = await requireProFeature(restaurantId);
      const updated = await addonGroups.setVisible(restaurant.id, id, visible, now());
      if (!updated) throw new AddonGroupNotFoundError();
      return hydrateGroup(updated);
    },

    async reorder(restaurantId: string, input: ReorderAddonGroupsInput): Promise<void> {
      const restaurant = await requireProFeature(restaurantId);
      const all = await addonGroups.listGroups(restaurant.id);
      const reqIds = new Set(all.filter((g) => g.required).map((g) => g.id));
      const optIds = new Set(all.filter((g) => !g.required).map((g) => g.id));

      const sameSet = (ids: readonly string[], expected: ReadonlySet<string>) =>
        ids.length === expected.size && ids.every((id) => expected.has(id));

      if (!sameSet(input.required, reqIds) || !sameSet(input.optional, optIds)) {
        throw new ValidationError("order: must list every required and optional group id in its own block");
      }

      await addonGroups.reorder(restaurant.id, input.required, input.optional, now());
    },

    async remove(restaurantId: string, id: string): Promise<void> {
      const restaurant = await requireProFeature(restaurantId);
      if (!(await addonGroups.deleteGroup(restaurant.id, id))) throw new AddonGroupNotFoundError();
    },
  };
}

export type AddonGroupsService = ReturnType<typeof createAddonGroupsService>;

export function addonGroupsServiceFor(db: D1Database): AddonGroupsService {
  return createAddonGroupsService({
    restaurants: createRestaurantsRepository(db),
    products: createProductsRepository(db),
    addonGroups: createAddonGroupsRepository(db),
  });
}
