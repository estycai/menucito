import {
  MEDIA_CONTENT_TYPE,
  nextDuplicateProductName,
  normalizeMenuName,
  planLimitsFor,
  planMenuCopy,
  type CopyFromInput,
  type CopyLocaleItem,
  type LocaleSummary,
  type MenuCopyCategory,
  type MenuCopyCounts,
  type MenuCopyPlan,
  type MenuExportInput,
  type MenuExportResponse,
  type MenuExportTargetResult,
  type MenuImportInput,
  type PlanLimits,
  type ProductCopyInput,
  type ProductCopyResponse,
  type TransferTarget,
  type TransferTargetsResponse,
} from "@menucito/shared";
import type { NewAddonGroupRow, NewAddonRow, NewCategoryRow, NewProductRow, NewProductVariantRow } from "../db/schema";
import type { MemberContext } from "../env";
import {
  createLocaleCopyRepository,
  type AddonGroupCopySnapshot,
  type InitialLocaleCopyBatch,
  type LocaleCopyRepository,
  type ResolvedMenuCopyBatch,
} from "../repositories/locale-copy";
import { createMembersRepository, type MembersRepository } from "../repositories/members";
import { createRestaurantsRepository, type RestaurantsRepository } from "../repositories/restaurants";
import { createMediaStorage, keyFromPublicPath, publicPathFor, type MediaStorage } from "../storage/media";
import { CategoryNotFoundError, ProductNotFoundError } from "./catalog";
import { LocalPausedError, PlanLimitError, RestaurantNotFoundError, ValidationError } from "./errors";
import { deleteMediaQuietly } from "./uploads";

export interface MenuTransferDependencies {
  copyRepo: LocaleCopyRepository;
  restaurants: RestaurantsRepository;
  members: Pick<MembersRepository, "listAccessibleLocales">;
  storage: MediaStorage;
  limitsFor?: (plan: string) => PlanLimits;
  now?: () => Date;
  generateId?: () => string;
}

export interface InitialLocaleCopier {
  validateBeforeCreate(accountId: string, plan: string, copyFrom: CopyFromInput): Promise<void>;
  copyIntoNewLocale(sourceRestaurantId: string, targetRestaurantId: string, items: readonly CopyLocaleItem[]): Promise<void>;
}

async function copyMediaObject(
  storage: MediaStorage,
  sourcePublicUrl: string,
  folder: "products" | "logos" | "covers",
  targetRestaurantId: string,
  generateId: () => string,
): Promise<string | null> {
  const sourceKey = keyFromPublicPath(sourcePublicUrl);
  if (!sourceKey) return null;
  const stored = await storage.get(sourceKey);
  if (!stored) return null;
  const bytes = await new Response(stored.body).arrayBuffer();
  const destKey = `${folder}/${targetRestaurantId}/${generateId()}.webp`;
  await storage.put(destKey, bytes, stored.contentType ?? MEDIA_CONTENT_TYPE);
  return publicPathFor(destKey);
}

export function createMenuTransferService({
  copyRepo,
  restaurants,
  members,
  storage,
  limitsFor = planLimitsFor,
  now = () => new Date(),
  generateId = () => crypto.randomUUID(),
}: MenuTransferDependencies) {
  const cleanupMedia = (urls: readonly string[]) =>
    Promise.all(urls.map((url) => deleteMediaQuietly(storage, url, "menu-transfer")));

  async function accessibleLocalesMap(member: MemberContext): Promise<Map<string, LocaleSummary>> {
    const locales = await members.listAccessibleLocales(member.memberId, member.accountId, member.allLocales);
    return new Map(locales.map((locale) => [locale.id, locale]));
  }

  function assertProductLimit(plan: string, existingCount: number, addedCount: number) {
    if (addedCount <= 0) return;
    const { maxProducts } = limitsFor(plan);
    if (maxProducts !== null && existingCount + addedCount > maxProducts) {
      throw new PlanLimitError(`Tu plan permite hasta ${maxProducts} productos por local`, "products");
    }
  }

  function countProducts(snapshot: readonly MenuCopyCategory[]): number {
    return snapshot.reduce((sum, cat) => sum + cat.products.length, 0);
  }

  function assertSourceCategories(source: readonly MenuCopyCategory[], categoryIds: readonly string[]) {
    const known = new Set(source.map((cat) => cat.id));
    if (categoryIds.some((id) => !known.has(id))) throw new CategoryNotFoundError();
  }

  /** Resolves generated UUIDs and R2 photo copies into a concrete D1 batch for one target locale. */
  async function buildResolvedMenuBatch(
    targetRestaurantId: string,
    plan: MenuCopyPlan,
    at: Date,
    createdMediaUrls: string[],
    addonCopy?: {
      sourceGroups: readonly AddonGroupCopySnapshot[];
      targetGroups: readonly AddonGroupCopySnapshot[];
    },
  ): Promise<{ batch: ResolvedMenuCopyBatch; obsoleteTargetUrls: string[] }> {
    const copiedPhotoByOwner = new Map<string, string | null>();
    for (const photo of plan.photosToCopy) {
      const copiedUrl = await copyMediaObject(storage, photo.sourceImageUrl, "products", targetRestaurantId, generateId);
      if (copiedUrl) createdMediaUrls.push(copiedUrl);
      copiedPhotoByOwner.set(photo.ownerKey, copiedUrl);
    }

    const newCatIdByKey = new Map<string, string>();
    const categoriesToInsert: NewCategoryRow[] = plan.categoriesToCreate.map((cat) => {
      const id = generateId();
      newCatIdByKey.set(cat.key, id);
      return {
        id,
        restaurantId: targetRestaurantId,
        name: cat.name,
        position: cat.position,
        isFeatured: cat.featured,
        createdAt: at,
        updatedAt: at,
      };
    });

    let featuredCategoryId: string | null = null;
    if (plan.featuredCategory) {
      featuredCategoryId =
        plan.featuredCategory.kind === "existing"
          ? plan.featuredCategory.id
          : (newCatIdByKey.get(plan.featuredCategory.key) ?? null);
    }

    // Copy addon groups when requested (full menu copy / import / export) and build sourceId -> targetId map.
    const addonGroupsToInsert: NewAddonGroupRow[] = [];
    const addonsToInsert: NewAddonRow[] = [];
    const targetGroupIdBySourceId = new Map<string, string>();
    if (addonCopy && addonCopy.sourceGroups.length > 0) {
      const targetByNormTitle = new Map<string, string>();
      let nextReqPos = 0;
      let nextOptPos = 0;
      for (const tg of addonCopy.targetGroups) {
        const key = normalizeMenuName(tg.group.title);
        if (!targetByNormTitle.has(key)) targetByNormTitle.set(key, tg.group.id);
        if (tg.group.required && tg.group.position >= nextReqPos) nextReqPos = tg.group.position + 1;
        if (!tg.group.required && tg.group.position >= nextOptPos) nextOptPos = tg.group.position + 1;
      }
      for (const sg of addonCopy.sourceGroups) {
        const key = normalizeMenuName(sg.group.title);
        const existingId = targetByNormTitle.get(key);
        if (existingId) {
          targetGroupIdBySourceId.set(sg.group.id, existingId);
          continue;
        }
        const newGroupId = generateId();
        targetByNormTitle.set(key, newGroupId);
        targetGroupIdBySourceId.set(sg.group.id, newGroupId);
        addonGroupsToInsert.push({
          id: newGroupId,
          restaurantId: targetRestaurantId,
          title: sg.group.title,
          required: sg.group.required,
          minQty: sg.group.minQty,
          maxQty: sg.group.maxQty,
          visible: sg.group.visible,
          position: sg.group.required ? nextReqPos++ : nextOptPos++,
          createdAt: at,
          updatedAt: at,
        });
        sg.addons.forEach((addon, idx) => {
          addonsToInsert.push({
            id: generateId(),
            groupId: newGroupId,
            name: addon.name,
            priceCents: addon.priceCents,
            costCents: addon.costCents,
            maxQty: addon.maxQty,
            visible: addon.visible,
            available: addon.available,
            position: idx,
          });
        });
      }
    }

    const productAddonGroupsToReplaceProductIds: string[] = [];
    const productAddonGroupsToInsert: { productId: string; groupId: string }[] = [];

    const variantsToInsert: NewProductVariantRow[] = [];
    const productsToInsert: NewProductRow[] = plan.productsToCreate.map((prod) => {
      const id = generateId();
      const categoryId =
        prod.targetCategory.kind === "existing"
          ? prod.targetCategory.id
          : newCatIdByKey.get(prod.targetCategory.key)!;
      const imageUrl = prod.sourceImageUrl ? (copiedPhotoByOwner.get(`create:${prod.key}`) ?? null) : null;

      prod.variants.forEach((variant, position) => {
        variantsToInsert.push({
          id: generateId(),
          productId: id,
          name: variant.name,
          priceCents: variant.priceCents,
          costCents: variant.costCents,
          visible: variant.visible,
          available: variant.available,
          position,
        });
      });

      for (const srcGroupId of prod.sourceAddonGroupIds) {
        const mappedGroupId = targetGroupIdBySourceId.get(srcGroupId);
        if (mappedGroupId) productAddonGroupsToInsert.push({ productId: id, groupId: mappedGroupId });
      }

      return {
        id,
        restaurantId: targetRestaurantId,
        categoryId,
        name: prod.name,
        description: prod.description,
        priceCents: prod.priceCents,
        imageUrl,
        available: prod.available,
        position: prod.position,
        createdAt: at,
        updatedAt: at,
      };
    });

    const obsoleteTargetUrls: string[] = [];
    const variantsToReplaceProductIds: string[] = [];
    const productsToUpdate = plan.productsToUpdate.map((upd) => {
      const imageUrl = upd.sourceImageUrl ? (copiedPhotoByOwner.get(`update:${upd.targetProductId}`) ?? null) : null;
      if (upd.previousImageUrl) obsoleteTargetUrls.push(upd.previousImageUrl);
      variantsToReplaceProductIds.push(upd.targetProductId);

      upd.variants.forEach((variant, position) => {
        variantsToInsert.push({
          id: generateId(),
          productId: upd.targetProductId,
          name: variant.name,
          priceCents: variant.priceCents,
          costCents: variant.costCents,
          visible: variant.visible,
          available: variant.available,
          position,
        });
      });

      if (addonCopy) {
        productAddonGroupsToReplaceProductIds.push(upd.targetProductId);
        for (const srcGroupId of upd.sourceAddonGroupIds) {
          const mappedGroupId = targetGroupIdBySourceId.get(srcGroupId);
          if (mappedGroupId) productAddonGroupsToInsert.push({ productId: upd.targetProductId, groupId: mappedGroupId });
        }
      }

      return {
        id: upd.targetProductId,
        description: upd.description,
        priceCents: upd.priceCents,
        imageUrl,
      };
    });

    return {
      batch: {
        categoriesToInsert,
        featuredCategoryId,
        productsToInsert,
        productsToUpdate,
        variantsToReplaceProductIds,
        variantsToInsert,
        addonGroupsToInsert,
        addonsToInsert,
        productAddonGroupsToReplaceProductIds,
        productAddonGroupsToInsert,
      },
      obsoleteTargetUrls,
    };
  }

  async function executeMenuPlan(
    targetRestaurantId: string,
    plan: MenuCopyPlan,
    addonCopy?: {
      sourceGroups: readonly AddonGroupCopySnapshot[];
      targetGroups: readonly AddonGroupCopySnapshot[];
    },
  ): Promise<void> {
    const at = now();
    const createdMediaUrls: string[] = [];
    let obsoleteTargetUrls: string[];
    try {
      const resolved = await buildResolvedMenuBatch(targetRestaurantId, plan, at, createdMediaUrls, addonCopy);
      obsoleteTargetUrls = resolved.obsoleteTargetUrls;
      await copyRepo.applyMenuCopyBatch(targetRestaurantId, resolved.batch, at);
    } catch (error) {
      await cleanupMedia(createdMediaUrls);
      throw error;
    }
    await cleanupMedia(obsoleteTargetUrls);
  }

  return {
    /**
     * `GET /api/menu/transfer-targets?productId=`: accessible other locales of the account with
     * their category summary or per-product conflict status (`ok`, `exists`, `missingCategory`).
     */
    async listTransferTargets(member: MemberContext, productId?: string): Promise<TransferTargetsResponse> {
      const locales = (await members.listAccessibleLocales(member.memberId, member.accountId, member.allLocales)).filter(
        (locale) => locale.id !== member.restaurantId,
      );

      let sourceProductContext: { categoryName: string; normCategory: string; productName: string; normProduct: string } | null = null;
      if (productId !== undefined) {
        const sourceSnapshot = await copyRepo.readMenuSnapshot(member.restaurantId);
        for (const cat of sourceSnapshot) {
          const prod = cat.products.find((candidate) => candidate.id === productId);
          if (prod) {
            sourceProductContext = {
              categoryName: cat.name,
              normCategory: normalizeMenuName(cat.name),
              productName: prod.name,
              normProduct: normalizeMenuName(prod.name),
            };
            break;
          }
        }
        if (!sourceProductContext) throw new ProductNotFoundError();
      }

      const targets: TransferTarget[] = await Promise.all(
        locales.map(async (locale) => {
          const snapshot = await copyRepo.readMenuSnapshot(locale.id);
          const productCount = countProducts(snapshot);

          if (locale.paused) {
            return { id: locale.id, name: locale.name, slug: locale.slug, logoUrl: locale.logoUrl, status: "paused", categories: [], productCount };
          }
          if (!sourceProductContext) {
            return {
              id: locale.id,
              name: locale.name,
              slug: locale.slug,
              logoUrl: locale.logoUrl,
              status: "ok",
              categories: snapshot.map((cat) => ({ id: cat.id, name: cat.name, productCount: cat.products.length })),
              productCount,
            };
          }

          const matchedCat = snapshot.find((cat) => normalizeMenuName(cat.name) === sourceProductContext.normCategory);
          if (!matchedCat) {
            return {
              id: locale.id,
              name: locale.name,
              slug: locale.slug,
              logoUrl: locale.logoUrl,
              status: "missingCategory",
              categories: [],
              productCount,
              missingCategoryName: sourceProductContext.categoryName,
            };
          }

          const taken = new Set(matchedCat.products.map((p) => normalizeMenuName(p.name)));
          if (taken.has(sourceProductContext.normProduct)) {
            return {
              id: locale.id,
              name: locale.name,
              slug: locale.slug,
              logoUrl: locale.logoUrl,
              status: "exists",
              categories: [],
              productCount,
              duplicateName: nextDuplicateProductName(sourceProductContext.productName, taken),
            };
          }

          return {
            id: locale.id,
            name: locale.name,
            slug: locale.slug,
            logoUrl: locale.logoUrl,
            status: "ok",
            categories: [],
            productCount,
          };
        }),
      );

      return { targets };
    },

    /** `POST /api/menu/import`: copies selected categories from `fromRestaurantId` into the active locale. */
    async importMenu(member: MemberContext, input: MenuImportInput): Promise<MenuCopyCounts> {
      if (input.fromRestaurantId === member.restaurantId) {
        throw new ValidationError("fromRestaurantId: elegí otro local como origen");
      }
      const accessible = await accessibleLocalesMap(member);
      if (!accessible.has(input.fromRestaurantId)) throw new RestaurantNotFoundError();

      const [targetRestaurant, sourceSnapshot, targetSnapshot, sourceGroups, targetGroups] = await Promise.all([
        restaurants.findById(member.restaurantId),
        copyRepo.readMenuSnapshot(input.fromRestaurantId),
        copyRepo.readMenuSnapshot(member.restaurantId),
        copyRepo.readAddonGroupsSnapshot(input.fromRestaurantId),
        copyRepo.readAddonGroupsSnapshot(member.restaurantId),
      ]);
      if (!targetRestaurant) throw new RestaurantNotFoundError();
      assertSourceCategories(sourceSnapshot, input.categoryIds);

      const plan = planMenuCopy(sourceSnapshot, targetSnapshot, {
        categoryIds: input.categoryIds,
        onConflict: input.onConflict,
      });
      assertProductLimit(targetRestaurant.plan, countProducts(targetSnapshot), plan.productsToCreate.length);

      await executeMenuPlan(member.restaurantId, plan, { sourceGroups, targetGroups });
      return plan.counts;
    },

    /**
     * `POST /api/menu/export`: copies selected categories from the active locale to one or more targets.
     * Validates every target and its `maxProducts` cap BEFORE writing to any of them (zero partial writes).
     */
    async exportMenu(member: MemberContext, input: MenuExportInput): Promise<MenuExportResponse> {
      if (input.toRestaurantIds.includes(member.restaurantId)) {
        throw new ValidationError("toRestaurantIds: no podés exportar al mismo local activo");
      }
      const accessible = await accessibleLocalesMap(member);
      for (const targetId of input.toRestaurantIds) {
        const target = accessible.get(targetId);
        if (!target) throw new RestaurantNotFoundError();
        if (target.paused) throw new LocalPausedError();
      }

      const [activeRestaurant, sourceSnapshot, sourceGroups] = await Promise.all([
        restaurants.findById(member.restaurantId),
        copyRepo.readMenuSnapshot(member.restaurantId),
        copyRepo.readAddonGroupsSnapshot(member.restaurantId),
      ]);
      if (!activeRestaurant) throw new RestaurantNotFoundError();
      assertSourceCategories(sourceSnapshot, input.categoryIds);

      const plannedTargets = await Promise.all(
        input.toRestaurantIds.map(async (targetId) => {
          const [targetSnapshot, targetGroups] = await Promise.all([
            copyRepo.readMenuSnapshot(targetId),
            copyRepo.readAddonGroupsSnapshot(targetId),
          ]);
          const plan = planMenuCopy(sourceSnapshot, targetSnapshot, {
            categoryIds: input.categoryIds,
            onConflict: input.onConflict,
          });
          assertProductLimit(activeRestaurant.plan, countProducts(targetSnapshot), plan.productsToCreate.length);
          return { target: accessible.get(targetId)!, plan, targetGroups };
        }),
      );

      const results: MenuExportTargetResult[] = [];
      for (const { target, plan, targetGroups } of plannedTargets) {
        await executeMenuPlan(target.id, plan, { sourceGroups, targetGroups });
        results.push({ restaurantId: target.id, name: target.name, ...plan.counts });
      }
      return { results };
    },

    /** `POST /api/products/:id/copy-to`: copies one product from the active locale to another locale. */
    async copyProductTo(
      member: MemberContext,
      productId: string,
      input: ProductCopyInput,
    ): Promise<ProductCopyResponse> {
      if (input.restaurantId === member.restaurantId) {
        throw new ValidationError("restaurantId: elegí otro local de destino");
      }
      const accessible = await accessibleLocalesMap(member);
      const targetLocale = accessible.get(input.restaurantId);
      if (!targetLocale) throw new RestaurantNotFoundError();
      if (targetLocale.paused) throw new LocalPausedError();

      const [targetRestaurant, sourceSnapshot, targetSnapshot] = await Promise.all([
        restaurants.findById(targetLocale.id),
        copyRepo.readMenuSnapshot(member.restaurantId),
        copyRepo.readMenuSnapshot(targetLocale.id),
      ]);
      if (!targetRestaurant) throw new RestaurantNotFoundError();

      const sourceCategory = sourceSnapshot.find((cat) => cat.products.some((p) => p.id === productId));
      const sourceProduct = sourceCategory?.products.find((p) => p.id === productId);
      if (!sourceCategory || !sourceProduct) throw new ProductNotFoundError();

      const plan = planMenuCopy(sourceSnapshot, targetSnapshot, {
        categoryIds: [sourceCategory.id],
        productIds: [productId],
        onConflict: input.onConflict,
      });
      assertProductLimit(targetRestaurant.plan, countProducts(targetSnapshot), plan.productsToCreate.length);

      await executeMenuPlan(targetLocale.id, plan);
      const action = plan.counts.productsUpdated > 0 ? "updated" : "created";
      const productName = plan.productsToCreate[0]?.name ?? sourceProduct.name;
      return {
        restaurantId: targetLocale.id,
        restaurantName: targetLocale.name,
        action,
        productName,
        categoryCreated: plan.counts.categoriesCreated > 0,
      };
    },

    /** Pre-insert validation for `POST /api/restaurants` when `copyFrom` is given. */
    async validateBeforeCreate(accountId: string, plan: string, copyFrom: CopyFromInput): Promise<void> {
      const source = await restaurants.findById(copyFrom.restaurantId);
      if (!source || source.accountId !== accountId) throw new RestaurantNotFoundError();
      if (copyFrom.items.includes("menu")) {
        const snapshot = await copyRepo.readMenuSnapshot(source.id);
        assertProductLimit(plan, 0, countProducts(snapshot));
      }
    },

    /** Applies the owner's chosen `copyFrom.items` into a freshly created locale in one D1 batch. */
    async copyIntoNewLocale(
      sourceRestaurantId: string,
      targetRestaurantId: string,
      items: readonly CopyLocaleItem[],
    ): Promise<void> {
      if (items.length === 0) return;
      const wanted = new Set(items);
      const [sourceData, sourceMenu, sourceGroups] = await Promise.all([
        copyRepo.readInitialCopySource(sourceRestaurantId),
        wanted.has("menu") ? copyRepo.readMenuSnapshot(sourceRestaurantId) : Promise.resolve(null),
        wanted.has("menu") ? copyRepo.readAddonGroupsSnapshot(sourceRestaurantId) : Promise.resolve([]),
      ]);
      if (!sourceData) throw new RestaurantNotFoundError();

      const at = now();
      const createdMediaUrls: string[] = [];
      try {
        const data: InitialLocaleCopyBatch = {};

        if (wanted.has("appearance") && sourceData.appearance) {
          const logoUrl = sourceData.appearance.logoUrl
            ? await copyMediaObject(storage, sourceData.appearance.logoUrl, "logos", targetRestaurantId, generateId)
            : null;
          if (logoUrl) createdMediaUrls.push(logoUrl);

          const coverUrl = sourceData.appearance.coverUrl
            ? await copyMediaObject(storage, sourceData.appearance.coverUrl, "covers", targetRestaurantId, generateId)
            : null;
          if (coverUrl) createdMediaUrls.push(coverUrl);

          data.appearance = {
            logoUrl,
            coverUrl,
            description: sourceData.appearance.description,
            bgColor: sourceData.appearance.bgColor,
            primaryColor: sourceData.appearance.primaryColor,
          };
        }

        if (wanted.has("hours")) {
          data.hours = sourceData.hours.map((slot) => ({
            id: generateId(),
            restaurantId: targetRestaurantId,
            weekday: slot.weekday,
            opensAt: slot.opensAt,
            closesAt: slot.closesAt,
            fulfillment: slot.fulfillment,
            sort: slot.sort,
          }));
        }

        if (wanted.has("payments")) {
          data.paymentMethods = sourceData.paymentMethods.map((pm) => ({
            restaurantId: targetRestaurantId,
            method: pm.method,
            enabled: pm.enabled,
            alias: pm.alias,
            holderName: pm.holderName,
          }));
        }

        if (wanted.has("orderSettings")) {
          if (sourceData.settings) {
            data.settingsPatch = {
              ...data.settingsPatch,
              acceptingOrders: sourceData.settings.acceptingOrders,
              acceptOrdersOutsideHours: sourceData.settings.acceptOrdersOutsideHours,
              minOrderCents: sourceData.settings.minOrderCents,
            };
          }
          data.orderMessages = sourceData.orderMessages.map((msg) => ({
            restaurantId: targetRestaurantId,
            fulfillment: msg.fulfillment,
            targetStatus: msg.targetStatus,
            body: msg.body,
            enabled: msg.enabled,
            updatedAt: at,
          }));
        }

        if (wanted.has("deliveryZones")) {
          data.deliveryAndTakeaway = { delivery: sourceData.delivery, takeaway: sourceData.takeaway };
          if (sourceData.settings) {
            // Never copy `address`, `addressNotes`, `lat`, `lng` or `placeId` (spec 20b, story 4).
            data.settingsPatch = {
              ...data.settingsPatch,
              shippingCents: sourceData.settings.shippingCents,
              deliveryMode: sourceData.settings.deliveryMode,
            };
          }
          data.deliveryZones = sourceData.deliveryZones.map((zone) => ({
            id: generateId(),
            restaurantId: targetRestaurantId,
            name: zone.name,
            color: zone.color,
            active: zone.active,
            sort: zone.sort,
            shape: zone.shape,
            radiusM: zone.radiusM,
            innerRadiusM: zone.innerRadiusM,
            polygon: zone.polygon,
            pricing: zone.pricing,
            priceCents: zone.priceCents,
            baseCents: zone.baseCents,
            perKmCents: zone.perKmCents,
            minShippingCents: zone.minShippingCents,
            maxShippingCents: zone.maxShippingCents,
            minOrderCents: zone.minOrderCents,
            freeFromCents: zone.freeFromCents,
            createdAt: at,
            updatedAt: at,
          }));
        }

        if (wanted.has("customerTags")) {
          data.customerTags = sourceData.customerTags.map((tag) => ({
            id: generateId(),
            restaurantId: targetRestaurantId,
            name: tag.name,
            color: tag.color,
            createdAt: at,
          }));
        }

        if (sourceMenu) {
          const plan = planMenuCopy(sourceMenu, [], { onConflict: "skip" });
          const resolved = await buildResolvedMenuBatch(targetRestaurantId, plan, at, createdMediaUrls, {
            sourceGroups,
            targetGroups: [],
          });
          data.menu = resolved.batch;
        }

        await copyRepo.applyInitialLocaleCopyBatch(targetRestaurantId, data, at);
      } catch (error) {
        await cleanupMedia(createdMediaUrls);
        await copyRepo.deleteRestaurant(targetRestaurantId).catch(() => undefined);
        throw error;
      }
    },
  };
}

export type MenuTransferService = ReturnType<typeof createMenuTransferService>;

export function menuTransferServiceFor(db: D1Database, bucket: R2Bucket): MenuTransferService {
  return createMenuTransferService({
    copyRepo: createLocaleCopyRepository(db),
    restaurants: createRestaurantsRepository(db),
    members: createMembersRepository(db),
    storage: createMediaStorage(bucket),
  });
}
