import {
  COUPON_MESSAGES,
  COUPON_ORDERS_PAGE_SIZE,
  COUPON_PAGE_SIZE,
  DEFAULT_COUPON_MESSAGE,
  MAX_MONEY_CENTS,
  couponDiscount,
  couponStatus,
  couponSummary,
  hasPermission,
  localDateKey,
  normalizeCouponCode,
  planLimitsFor,
  specialCouponCode,
  type CouponAudience,
  type CouponCustomerOption,
  type CouponDetail,
  type CouponKind,
  type CouponListItem,
  type CouponListQuery,
  type CouponListResponse,
  type CouponLocaleRef,
  type CouponMessageInput,
  type CouponMessageResponse,
  type CouponOptionsResponse,
  type CouponOrdersResponse,
  type CouponScope,
  type CouponValidationResponse,
  type CreateCouponInput,
  type MarkCouponOpenedInput,
  type OfferCouponInput,
  type OfferCouponRecipient,
  type OfferCouponResponse,
  type PermissionKey,
  type SpecialCouponsInput,
  type UpdateCouponInput,
} from "@menucito/shared";
import type { PromoCodeRow } from "../db/schema";
import { createCouponsRepository, type CouponsRepository, type CreateCouponRowData } from "../repositories/coupons";
import { UniqueViolationError } from "../repositories/errors";
import {
  CouponCodeInUseError,
  CouponInUseError,
  CouponLockedError,
  CouponNotFoundError,
  CouponNotOfferableError,
  CouponRejectedError,
  CustomerNotFoundError,
  CustomerOptedOutError,
  ForbiddenError,
  ValidationError,
} from "./errors";

export interface CouponActor {
  accountId: string;
  restaurantId: string;
  memberId: string;
  isOwner: boolean;
  allLocales: boolean;
  active: boolean;
  permissions: readonly PermissionKey[];
  role: { active: boolean };
}

export interface EvaluatedCoupon {
  coupon: PromoCodeRow;
  discountCents: number;
  eligibleCents: number;
  needsPhone: boolean;
  /** Effective max uses for this phone (`maxUsesPerCustomer + extraUses`), or `null` if unlimited. */
  customerMaxUses: number | null;
  lines: {
    productId: string;
    eligible: boolean;
    discountCents: number;
  }[];
}

export interface EvaluateCouponInput {
  accountId: string;
  plan: string;
  restaurantId: string;
  code: string;
  lines: readonly { productId: string; categoryId: string | null; subtotalCents: number }[];
  subtotalCents: number;
  phone: string | null;
}

export interface CouponsServiceDependencies {
  coupons: CouponsRepository;
  now?: () => Date;
  generateId?: () => string;
  random?: () => number;
}

export function createCouponsService({
  coupons,
  now = () => new Date(),
  generateId = () => crypto.randomUUID(),
  random = Math.random,
}: CouponsServiceDependencies) {
  function canAccessAllLocales(actor: CouponActor): boolean {
    return actor.isOwner || actor.allLocales;
  }

  function canViewCustomers(actor: CouponActor): boolean {
    return hasPermission(actor, "customers.view");
  }

  function coveredLocalesOf(
    row: PromoCodeRow,
    localeIds: readonly string[],
    accountLocales: readonly CouponLocaleRef[],
  ): CouponLocaleRef[] {
    if (row.allLocales) return [...accountLocales];
    const idSet = new Set(localeIds);
    return accountLocales.filter((l) => idSet.has(l.id));
  }

  function canViewCoupon(row: PromoCodeRow, covered: readonly CouponLocaleRef[], memberLocaleSet: ReadonlySet<string>): boolean {
    if (row.allLocales) return memberLocaleSet.size > 0;
    return covered.some((l) => memberLocaleSet.has(l.id));
  }

  function canEditCoupon(
    actor: CouponActor,
    row: PromoCodeRow,
    covered: readonly CouponLocaleRef[],
    memberLocaleSet: ReadonlySet<string>,
  ): boolean {
    if (!hasPermission(actor, "coupons.edit")) return false;
    if (row.allLocales) return canAccessAllLocales(actor);
    return covered.every((l) => memberLocaleSet.has(l.id));
  }

  function toListItem(
    actor: CouponActor,
    row: PromoCodeRow,
    covered: CouponLocaleRef[],
    memberLocaleSet: ReadonlySet<string>,
    usedCount: number,
  ): CouponListItem {
    const kind = row.kind as CouponKind;
    const scope = row.scope as CouponScope;
    const audience = row.audience as CouponAudience;
    return {
      id: row.id,
      code: row.code,
      kind,
      value: row.value,
      capCents: row.capCents,
      summary: couponSummary({ kind, value: row.value, capCents: row.capCents }),
      scope,
      audience,
      allLocales: row.allLocales,
      locales: covered,
      minOrderCents: row.minOrderCents,
      maxUses: row.maxUses,
      maxUsesPerCustomer: row.maxUsesPerCustomer,
      usedCount,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      active: row.active,
      status: couponStatus(
        {
          active: row.active,
          startsAt: row.startsAt,
          endsAt: row.endsAt,
          maxUses: row.maxUses,
          usedCount,
        },
        now(),
      ),
      canEdit: canEditCoupon(actor, row, covered, memberLocaleSet),
      createdAt: row.createdAt.getTime(),
    };
  }

  async function loadAccessibleCoupon(actor: CouponActor, id: string) {
    const [row, accountLocales, memberLocaleIds] = await Promise.all([
      coupons.findById(actor.accountId, id),
      coupons.listAccountLocales(actor.accountId),
      coupons.listMemberLocaleIds(actor.accountId, actor.memberId, actor.allLocales, actor.isOwner),
    ]);
    if (!row) throw new CouponNotFoundError();
    const localeIdsMap = await coupons.listLocaleIdsByCoupon([row.id]);
    const covered = coveredLocalesOf(row, localeIdsMap.get(row.id) ?? [], accountLocales);
    const memberLocaleSet = new Set(memberLocaleIds);
    if (!canViewCoupon(row, covered, memberLocaleSet)) throw new CouponNotFoundError();
    return { row, accountLocales, memberLocaleIds, memberLocaleSet, covered };
  }

  return {
    async list(actor: CouponActor, query: CouponListQuery): Promise<CouponListResponse> {
      const [rows, accountLocales, memberLocaleIds] = await Promise.all([
        coupons.listByAccount(actor.accountId),
        coupons.listAccountLocales(actor.accountId),
        coupons.listMemberLocaleIds(actor.accountId, actor.memberId, actor.allLocales, actor.isOwner),
      ]);
      const memberLocaleSet = new Set(memberLocaleIds);
      const ids = rows.map((r) => r.id);
      const [localeIdsMap, usageMap, phonesByCoupon] = await Promise.all([
        coupons.listLocaleIdsByCoupon(ids),
        coupons.usageCountsByCoupon(ids),
        query.q ? coupons.listCustomerPhonesByCoupon(ids) : Promise.resolve(new Map<string, string[]>()),
      ]);

      let customerMatchedCouponIds: Set<string> | null = null;
      if (query.q && canViewCustomers(actor)) {
        const matchedCustomers = await coupons.searchCustomers(memberLocaleIds, query.q);
        const matchedPhones = new Set(matchedCustomers.map((c) => c.phone));
        customerMatchedCouponIds = new Set<string>();
        for (const [cid, phones] of phonesByCoupon.entries()) {
          if (phones.some((p) => matchedPhones.has(p))) customerMatchedCouponIds.add(cid);
        }
      }

      const qLower = query.q?.toLowerCase();
      const filtered: CouponListItem[] = [];
      for (const row of rows) {
        const covered = coveredLocalesOf(row, localeIdsMap.get(row.id) ?? [], accountLocales);
        if (!canViewCoupon(row, covered, memberLocaleSet)) continue;
        const usedCount = usageMap.get(row.id)?.usedCount ?? 0;
        const item = toListItem(actor, row, covered, memberLocaleSet, usedCount);

        if (query.status && item.status !== query.status) continue;
        if (query.restaurantId) {
          if (!memberLocaleSet.has(query.restaurantId)) continue;
          const coversRequested = item.allLocales || item.locales.some((l) => l.id === query.restaurantId);
          if (!coversRequested) continue;
        }
        if (qLower) {
          const matchesCode = item.code.toLowerCase().includes(qLower);
          const matchesCustomer = customerMatchedCouponIds?.has(item.id) ?? false;
          if (!matchesCode && !matchesCustomer) continue;
        }
        filtered.push(item);
      }
      if (query.sort === "offer") {
        // Reusable coupons, then personal one-use ones, then the ones that cannot be offered (stable sort).
        const rank = (item: CouponListItem) =>
          item.status !== "active" && item.status !== "scheduled"
            ? 2
            : item.audience === "linked" && item.maxUses === 1
              ? 1
              : 0;
        filtered.sort((a, b) => rank(a) - rank(b));
      }

      const total = filtered.length;
      const start = (query.page - 1) * COUPON_PAGE_SIZE;
      return {
        items: filtered.slice(start, start + COUPON_PAGE_SIZE),
        total,
        page: query.page,
        pageSize: COUPON_PAGE_SIZE,
      };
    },

    async detail(actor: CouponActor, id: string): Promise<CouponDetail> {
      const { row, memberLocaleIds, memberLocaleSet, covered } = await loadAccessibleCoupon(actor, id);
      const [usageMap, stats, targets, links, phoneUsage] = await Promise.all([
        coupons.usageCountsByCoupon([row.id]),
        coupons.statsForLocales(row.id, memberLocaleIds),
        coupons.listTargetsDetailed(row.id),
        coupons.listCustomerLinks(row.id),
        coupons.countActiveUsesGroupedByPhone(row.id),
      ]);

      const usage = usageMap.get(row.id) ?? { usedCount: 0, totalOrdersCount: 0 };
      const base = toListItem(actor, row, covered, memberLocaleSet, usage.usedCount);

      const targetLocalesSet = new Set(targets.map((t) => t.restaurantId));
      const localesWithoutTargets =
        base.scope === "items" ? covered.filter((l) => !targetLocalesSet.has(l.id)) : [];

      let linkedCustomers: CouponDetail["linkedCustomers"] = null;
      if (canViewCustomers(actor)) {
        const phones = links.map((l) => l.phone);
        const [namesByPhone, activeCustomersByPhone] = await Promise.all([
          coupons.findCustomerNamesByPhones(memberLocaleIds, phones),
          coupons.findCustomersByPhones(actor.restaurantId, phones),
        ]);
        linkedCustomers = links.map((l) => {
          const info = namesByPhone.get(l.phone);
          const activeCust = activeCustomersByPhone.get(l.phone);
          return {
            phone: l.phone,
            name: info?.name ?? null,
            locales: info?.locales ?? [],
            extraUses: l.extraUses,
            usedCount: phoneUsage.get(l.phone) ?? 0,
            linkedAt: l.linkedAt.getTime(),
            whatsappOpenedAt: l.whatsappOpenedAt ? l.whatsappOpenedAt.getTime() : null,
            customerId: activeCust?.id ?? null,
            whatsappOptOut: activeCust?.whatsappOptOut ?? false,
            whatsappOptInAt: activeCust?.whatsappOptInAt ?? null,
          };
        });
      }

      return {
        ...base,
        hasOrders: usage.totalOrdersCount > 0,
        canDelete: base.canEdit && usage.totalOrdersCount === 0,
        totalDiscountCents: stats.totalDiscountCents,
        totalSalesCents: stats.totalSalesCents,
        targets,
        localesWithoutTargets,
        linkedCustomersCount: links.length,
        linkedCustomers,
        updatedAt: row.updatedAt.getTime(),
      };
    },

    async orders(actor: CouponActor, id: string, page: number): Promise<CouponOrdersResponse> {
      const { row, memberLocaleIds } = await loadAccessibleCoupon(actor, id);
      const { items, total } = await coupons.listOrders(row.id, memberLocaleIds, page, COUPON_ORDERS_PAGE_SIZE);
      return { items, total, page, pageSize: COUPON_ORDERS_PAGE_SIZE };
    },

    async options(actor: CouponActor): Promise<CouponOptionsResponse> {
      const memberLocaleIds = await coupons.listMemberLocaleIds(
        actor.accountId,
        actor.memberId,
        actor.allLocales,
        actor.isOwner,
      );
      const locales = await coupons.listOptions(memberLocaleIds);
      return {
        canSelectAllLocales: canAccessAllLocales(actor),
        canViewCustomers: canViewCustomers(actor),
        locales,
      };
    },

    async searchCustomers(actor: CouponActor, q?: string, restaurantIdsParam?: string): Promise<CouponCustomerOption[]> {
      if (!canViewCustomers(actor)) {
        throw new ForbiddenError("Necesitás permiso para ver clientes");
      }
      const memberLocaleIds = await coupons.listMemberLocaleIds(
        actor.accountId,
        actor.memberId,
        actor.allLocales,
        actor.isOwner,
      );
      const memberSet = new Set(memberLocaleIds);
      let targetLocaleIds = memberLocaleIds;
      if (restaurantIdsParam) {
        const requested = restaurantIdsParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        targetLocaleIds = requested.filter((id) => memberSet.has(id));
      }
      return coupons.searchCustomers(targetLocaleIds, q);
    },

    async create(actor: CouponActor, input: CreateCouponInput): Promise<CouponDetail> {
      const [accountLocales, memberLocaleIds] = await Promise.all([
        coupons.listAccountLocales(actor.accountId),
        coupons.listMemberLocaleIds(actor.accountId, actor.memberId, actor.allLocales, actor.isOwner),
      ]);
      const memberLocaleSet = new Set(memberLocaleIds);
      const accountLocaleMap = new Map(accountLocales.map((l) => [l.id, l]));

      if (input.allLocales && !canAccessAllLocales(actor)) {
        throw new ForbiddenError("Solo quien tiene acceso a todos los locales puede elegir 'Todos los locales'");
      }

      if (!input.allLocales) {
        for (const rid of input.restaurantIds) {
          const locale = accountLocaleMap.get(rid);
          if (!locale || !memberLocaleSet.has(rid)) {
            throw new ValidationError("Elegiste un local al que no tenés acceso");
          }
          if (locale.paused) {
            throw new ValidationError(`El local ${locale.name} está pausado`);
          }
        }
      }

      if (input.audience === "linked" && input.customerPhones.length > 0 && !canViewCustomers(actor)) {
        throw new ForbiddenError("Necesitás permiso para ver clientes para vincularlos a un cupón");
      }

      const coveredIds = new Set(input.allLocales ? accountLocales.map((l) => l.id) : input.restaurantIds);
      const targets = input.scope === "items"
        ? input.targets.filter((t) => coveredIds.has(t.restaurantId))
        : [];
      if (input.scope === "items") {
        if (targets.length === 0) throw new ValidationError(COUPON_MESSAGES.targetsRequired);
        if (!(await coupons.validateTargetsExist(actor.accountId, targets))) {
          throw new ValidationError("Alguno de los productos o categorías elegidos no existe");
        }
      }

      const existing = await coupons.findByCode(actor.accountId, input.code);
      if (existing) throw new CouponCodeInUseError();

      const id = generateId();
      try {
        await coupons.insert({
          id,
          accountId: actor.accountId,
          code: input.code,
          kind: input.kind,
          value: input.value,
          capCents: input.capCents,
          scope: input.scope,
          audience: input.audience,
          allLocales: input.allLocales,
          minOrderCents: input.minOrderCents,
          maxUses: input.maxUses,
          maxUsesPerCustomer: input.maxUsesPerCustomer,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          active: input.active,
          now: now(),
          restaurantIds: input.allLocales ? [] : input.restaurantIds,
          targets: targets.map((t) => ({
            id: generateId(),
            restaurantId: t.restaurantId,
            productId: t.productId,
            categoryId: t.categoryId,
          })),
          customerPhones: input.audience === "linked" ? input.customerPhones : [],
          linkedByMemberId: actor.memberId,
        });
      } catch (error) {
        if (error instanceof UniqueViolationError) throw new CouponCodeInUseError();
        throw error;
      }

      return this.detail(actor, id);
    },

    async update(actor: CouponActor, id: string, input: UpdateCouponInput): Promise<CouponDetail> {
      const { row, accountLocales, memberLocaleSet, covered } = await loadAccessibleCoupon(actor, id);
      if (!canEditCoupon(actor, row, covered, memberLocaleSet)) {
        throw new ForbiddenError("Solo podés editar cupones si tenés acceso a todos sus locales");
      }

      const usageMap = await coupons.usageCountsByCoupon([row.id]);
      const usage = usageMap.get(row.id) ?? { usedCount: 0, totalOrdersCount: 0 };
      const locked = usage.totalOrdersCount > 0;

      if (locked) {
        if (input.code !== undefined && input.code !== row.code) throw new CouponLockedError();
        if (input.kind !== undefined && input.kind !== row.kind) throw new CouponLockedError();
        if (input.value !== undefined && input.value !== row.value) throw new CouponLockedError();
        if (input.capCents !== undefined && input.capCents !== row.capCents) throw new CouponLockedError();
        if (input.scope !== undefined && input.scope !== row.scope) throw new CouponLockedError();
        if (input.audience !== undefined && input.audience !== row.audience) throw new CouponLockedError();
      }

      const nextKind = (input.kind ?? row.kind) as CouponKind;
      const nextValue = input.value ?? row.value;
      if (nextKind === "percent" && (nextValue < 1 || nextValue > 100)) {
        throw new ValidationError(COUPON_MESSAGES.percentInvalid);
      }
      if (nextKind === "fixed" && (nextValue < 1 || nextValue > MAX_MONEY_CENTS)) {
        throw new ValidationError(COUPON_MESSAGES.fixedInvalid);
      }

      const nextStartsAt = input.startsAt !== undefined ? input.startsAt : row.startsAt;
      const nextEndsAt = input.endsAt !== undefined ? input.endsAt : row.endsAt;
      if (nextStartsAt && nextEndsAt && nextStartsAt > nextEndsAt) {
        throw new ValidationError(COUPON_MESSAGES.dateRangeInvalid);
      }

      if (input.maxUses !== undefined && input.maxUses !== null && input.maxUses < usage.usedCount) {
        throw new ValidationError(`El límite total no puede ser menor a los ${usage.usedCount} usos que ya tiene`);
      }

      const nextAllLocales = input.allLocales !== undefined ? input.allLocales : row.allLocales;
      if (nextAllLocales && !canAccessAllLocales(actor)) {
        throw new ForbiddenError("Solo quien tiene acceso a todos los locales puede elegir 'Todos los locales'");
      }

      const accountLocaleMap = new Map(accountLocales.map((l) => [l.id, l]));
      let replaceLocales: string[] | undefined;
      if (input.allLocales !== undefined || input.restaurantIds !== undefined) {
        if (nextAllLocales) {
          replaceLocales = [];
        } else {
          const nextIds = [...new Set(input.restaurantIds ?? covered.map((l) => l.id))];
          if (nextIds.length === 0) throw new ValidationError(COUPON_MESSAGES.localesRequired);
          for (const rid of nextIds) {
            const locale = accountLocaleMap.get(rid);
            if (!locale || !memberLocaleSet.has(rid)) {
              throw new ValidationError("Elegiste un local al que no tenés acceso");
            }
            // Allow keeping a locale that became paused after creation, but block newly adding a paused one.
            const alreadyCovered = covered.some((c) => c.id === rid);
            if (locale.paused && !alreadyCovered) {
              throw new ValidationError(`El local ${locale.name} está pausado`);
            }
          }
          replaceLocales = nextIds;
        }
      }

      const nextScope = (input.scope ?? row.scope) as CouponScope;
      let replaceTargets: { id: string; restaurantId: string; productId: string | null; categoryId: string | null }[] | undefined;
      if (nextScope === "all" && input.scope === "all") {
        replaceTargets = [];
      } else if (nextScope === "items" && row.scope !== "items" && input.targets === undefined) {
        throw new ValidationError(COUPON_MESSAGES.targetsRequired);
      } else if (input.targets !== undefined) {
        const nextCoveredIds = new Set(
          nextAllLocales ? accountLocales.map((l) => l.id) : (replaceLocales ?? covered.map((l) => l.id)),
        );
        const filtered = input.targets.filter((t) => nextCoveredIds.has(t.restaurantId));
        if (nextScope === "items" && filtered.length === 0) {
          throw new ValidationError(COUPON_MESSAGES.targetsRequired);
        }
        if (!(await coupons.validateTargetsExist(actor.accountId, filtered))) {
          throw new ValidationError("Alguno de los productos o categorías elegidos no existe");
        }
        replaceTargets = filtered.map((t) => ({
          id: generateId(),
          restaurantId: t.restaurantId,
          productId: t.productId,
          categoryId: t.categoryId,
        }));
      }

      let replaceCustomerPhones: { phones: string[]; linkedByMemberId: string | null } | undefined;
      const nextAudience = (input.audience ?? row.audience) as CouponAudience;
      if (nextAudience === "everyone") {
        // An "everyone" coupon keeps the links made by offers (28b): they hold the extra uses.
        if (row.audience !== "everyone") replaceCustomerPhones = { phones: [], linkedByMemberId: null };
      } else if (input.customerPhones !== undefined) {
        if (!canViewCustomers(actor)) {
          throw new ForbiddenError("Necesitás permiso para ver clientes para vincularlos a un cupón");
        }
        replaceCustomerPhones = { phones: input.customerPhones, linkedByMemberId: actor.memberId };
      }

      if (input.code !== undefined && input.code.toLowerCase() !== row.code.toLowerCase()) {
        const collision = await coupons.findByCode(actor.accountId, input.code);
        if (collision && collision.id !== row.id) throw new CouponCodeInUseError();
      }

      try {
        await coupons.update(row.id, {
          ...(input.code !== undefined ? { code: input.code } : {}),
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(input.value !== undefined ? { value: input.value } : {}),
          ...(input.capCents !== undefined || input.kind === "fixed"
            ? { capCents: nextKind === "percent" ? (input.capCents ?? row.capCents) : null }
            : {}),
          ...(input.scope !== undefined ? { scope: input.scope } : {}),
          ...(input.audience !== undefined ? { audience: input.audience } : {}),
          ...(input.allLocales !== undefined ? { allLocales: input.allLocales } : {}),
          ...(input.minOrderCents !== undefined ? { minOrderCents: input.minOrderCents } : {}),
          ...(input.maxUses !== undefined ? { maxUses: input.maxUses } : {}),
          ...(input.maxUsesPerCustomer !== undefined ? { maxUsesPerCustomer: input.maxUsesPerCustomer } : {}),
          ...(input.startsAt !== undefined ? { startsAt: input.startsAt } : {}),
          ...(input.endsAt !== undefined ? { endsAt: input.endsAt } : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
          updatedAt: now(),
          replaceLocales,
          replaceTargets,
          replaceCustomerPhones,
        });
      } catch (error) {
        if (error instanceof UniqueViolationError) throw new CouponCodeInUseError();
        throw error;
      }

      return this.detail(actor, row.id);
    },

    async delete(actor: CouponActor, id: string): Promise<void> {
      const { row, memberLocaleSet, covered } = await loadAccessibleCoupon(actor, id);
      if (!canEditCoupon(actor, row, covered, memberLocaleSet)) {
        throw new ForbiddenError("Solo podés borrar cupones si tenés acceso a todos sus locales");
      }
      const usageMap = await coupons.usageCountsByCoupon([row.id]);
      const totalOrders = usageMap.get(row.id)?.totalOrdersCount ?? 0;
      if (totalOrders > 0) throw new CouponInUseError();
      await coupons.delete(row.id);
    },

    /** Links an existing coupon to customers of the active locale, guaranteeing >= 1 available use (spec 28b). */
    async offerLinks(actor: CouponActor, id: string, input: OfferCouponInput): Promise<OfferCouponResponse> {
      if (!hasPermission(actor, "coupons.offer") || !canViewCustomers(actor)) {
        throw new ForbiddenError("No tenés permiso para ofrecer cupones a clientes");
      }
      const { row, covered } = await loadAccessibleCoupon(actor, id);
      const coversActive = row.allLocales || covered.some((l) => l.id === actor.restaurantId);
      if (!coversActive) {
        throw new CouponNotOfferableError("Este cupón no vale en este local");
      }

      const [usageMap, existingLinks, phoneUsage, foundCustomers] = await Promise.all([
        coupons.usageCountsByCoupon([row.id]),
        coupons.listCustomerLinks(row.id),
        coupons.countActiveUsesGroupedByPhone(row.id),
        coupons.findCustomersByIds(actor.restaurantId, input.customerIds),
      ]);

      const usedTotal = usageMap.get(row.id)?.usedCount ?? 0;
      const status = couponStatus(
        {
          active: row.active,
          startsAt: row.startsAt,
          endsAt: row.endsAt,
          maxUses: row.maxUses,
          usedCount: usedTotal,
        },
        now(),
      );
      if (status !== "active" && status !== "scheduled") {
        throw new CouponNotOfferableError("Este cupón no se puede ofrecer porque no está activo ni programado");
      }

      const byId = new Map(foundCustomers.map((c) => [c.id, c]));
      if (byId.size !== input.customerIds.length) {
        throw new CustomerNotFoundError();
      }

      const linkByPhone = new Map(existingLinks.map((l) => [l.phone, l]));
      const current = now();
      const kind = row.kind as CouponKind;
      const scope = row.scope as CouponScope;
      const summary = couponSummary({ kind, value: row.value, capCents: row.capCents });

      const toUpsert: {
        phone: string;
        extraUses: number;
        linkedAt: Date;
        linkedByMemberId: string | null;
      }[] = [];
      const recipients: OfferCouponRecipient[] = [];

      for (const customerId of input.customerIds) {
        const customer = byId.get(customerId)!;
        const existing = linkByPhone.get(customer.phone);
        const usedByPhone = phoneUsage.get(customer.phone) ?? 0;
        const prevExtra = existing?.extraUses ?? 0;
        let nextExtra = prevExtra;
        if (row.maxUsesPerCustomer !== null) {
          const remaining = row.maxUsesPerCustomer + prevExtra - usedByPhone;
          if (remaining < 1) {
            nextExtra = usedByPhone - row.maxUsesPerCustomer + 1;
          }
        }
        const extraUsesAdded = nextExtra - prevExtra;

        if (!existing) {
          toUpsert.push({
            phone: customer.phone,
            extraUses: nextExtra,
            linkedAt: current,
            linkedByMemberId: actor.memberId,
          });
        } else if (nextExtra !== prevExtra) {
          toUpsert.push({
            phone: customer.phone,
            extraUses: nextExtra,
            linkedAt: existing.linkedAt,
            linkedByMemberId: actor.memberId,
          });
        }

        recipients.push({
          customerId: customer.id,
          name: customer.name,
          phone: customer.phone,
          whatsappOptOut: customer.whatsappOptOut,
          whatsappOptInAt: customer.whatsappOptInAt,
          couponId: row.id,
          code: row.code,
          kind,
          value: row.value,
          capCents: row.capCents,
          scope,
          summary,
          endsAt: row.endsAt,
          whatsappOpenedAt: existing?.whatsappOpenedAt ? existing.whatsappOpenedAt.getTime() : null,
          extraUsesAdded,
        });
      }

      await coupons.upsertCustomerLinks(row.id, toUpsert);

      return {
        recipients,
        remainingGlobalUses: row.maxUses !== null ? Math.max(0, row.maxUses - usedTotal) : null,
      };
    },

    /** Creates one personal 1-use coupon per selected customer in an atomic batch (spec 28b). */
    async createSpecial(actor: CouponActor, input: SpecialCouponsInput): Promise<OfferCouponResponse> {
      if (
        !hasPermission(actor, "coupons.edit") ||
        !hasPermission(actor, "coupons.offer") ||
        !canViewCustomers(actor)
      ) {
        throw new ForbiddenError("No tenés permiso para crear cupones especiales");
      }

      const [foundCustomers, existingCoupons] = await Promise.all([
        coupons.findCustomersByIds(actor.restaurantId, input.customerIds),
        coupons.listByAccount(actor.accountId),
      ]);
      const byId = new Map(foundCustomers.map((c) => [c.id, c]));
      if (byId.size !== input.customerIds.length) {
        throw new CustomerNotFoundError();
      }

      if (input.endsAt && input.endsAt < localDateKey(now().getTime())) {
        throw new ValidationError(COUPON_MESSAGES.endsAtPast);
      }

      const usedCodes = new Set(existingCoupons.map((c) => c.code.toLowerCase()));
      const current = now();
      const summary = couponSummary({ kind: input.kind, value: input.value, capCents: null });

      const batchItems: CreateCouponRowData[] = [];
      const recipients: OfferCouponRecipient[] = [];

      for (const customerId of input.customerIds) {
        const customer = byId.get(customerId)!;
        let code = "";
        for (let attempt = 0; attempt < 20; attempt++) {
          const candidate = specialCouponCode(customer.name, random);
          if (!usedCodes.has(candidate.toLowerCase())) {
            code = candidate;
            usedCodes.add(candidate.toLowerCase());
            break;
          }
        }
        if (!code) throw new CouponCodeInUseError();

        const couponId = generateId();
        batchItems.push({
          id: couponId,
          accountId: actor.accountId,
          code,
          kind: input.kind,
          value: input.value,
          capCents: null,
          scope: "all",
          audience: "linked",
          allLocales: false,
          minOrderCents: null,
          maxUses: 1,
          maxUsesPerCustomer: 1,
          startsAt: null,
          endsAt: input.endsAt,
          active: true,
          now: current,
          restaurantIds: [actor.restaurantId],
          targets: [],
          customerPhones: [customer.phone],
          linkedByMemberId: actor.memberId,
        });

        recipients.push({
          customerId: customer.id,
          name: customer.name,
          phone: customer.phone,
          whatsappOptOut: customer.whatsappOptOut,
          whatsappOptInAt: customer.whatsappOptInAt,
          couponId,
          code,
          kind: input.kind,
          value: input.value,
          capCents: null,
          scope: "all",
          summary,
          endsAt: input.endsAt,
          whatsappOpenedAt: null,
          extraUsesAdded: 0,
        });
      }

      try {
        await coupons.insertSpecialBatch(batchItems);
      } catch (error) {
        if (error instanceof UniqueViolationError) throw new CouponCodeInUseError();
        throw error;
      }

      return { recipients, remainingGlobalUses: null };
    },

    /** Records that WhatsApp was opened for a linked customer on a coupon (spec 28b). */
    async markOpened(
      actor: CouponActor,
      id: string,
      input: MarkCouponOpenedInput,
    ): Promise<{ whatsappOpenedAt: number }> {
      if (!hasPermission(actor, "coupons.offer") || !canViewCustomers(actor)) {
        throw new ForbiddenError("No tenés permiso para enviar cupones a clientes");
      }
      const { row, covered } = await loadAccessibleCoupon(actor, id);
      if (!row.allLocales && !covered.some((l) => l.id === actor.restaurantId)) {
        throw new CouponNotOfferableError("Este cupón no vale en este local");
      }
      const found = await coupons.findCustomersByIds(actor.restaurantId, [input.customerId]);
      const customer = found[0];
      if (!customer) throw new CustomerNotFoundError();
      if (customer.whatsappOptOut) throw new CustomerOptedOutError();

      const link = await coupons.findCustomerLink(row.id, customer.phone);
      if (!link) throw new CouponNotFoundError();

      const openedAt = now();
      await coupons.markWhatsappOpened(row.id, customer.phone, openedAt, actor.memberId);
      return { whatsappOpenedAt: openedAt.getTime() };
    },

    async getMessage(actor: CouponActor): Promise<CouponMessageResponse> {
      const message = await coupons.getCouponMessage(actor.restaurantId);
      return { message, defaultMessage: DEFAULT_COUPON_MESSAGE };
    },

    async setMessage(actor: CouponActor, input: CouponMessageInput): Promise<CouponMessageResponse> {
      await coupons.setCouponMessage(actor.restaurantId, input.message, now());
      return { message: input.message, defaultMessage: DEFAULT_COUPON_MESSAGE };
    },

    /**
     * Validates a coupon against an order's priced lines and optional customer phone.
     * Throws `CouponRejectedError` with the exact spec `reason` on any rejection.
     */
    async evaluateForOrder(input: EvaluateCouponInput): Promise<EvaluatedCoupon> {
      if (!planLimitsFor(input.plan).coupons) {
        throw new CouponRejectedError("not_found");
      }
      const code = normalizeCouponCode(input.code);
      const coupon = await coupons.findByCode(input.accountId, code);
      if (!coupon || !coupon.active) {
        throw new CouponRejectedError("not_found");
      }

      // Locale coverage
      if (!coupon.allLocales) {
        const localesMap = await coupons.listLocaleIdsByCoupon([coupon.id]);
        const covered = localesMap.get(coupon.id) ?? [];
        if (!covered.includes(input.restaurantId)) {
          throw new CouponRejectedError("not_found");
        }
      }

      // Argentina day dates
      const today = localDateKey(now().getTime());
      if (coupon.startsAt && today < coupon.startsAt) {
        throw new CouponRejectedError("not_found");
      }
      if (coupon.endsAt && today > coupon.endsAt) {
        throw new CouponRejectedError("expired");
      }

      // Global usage limit
      if (coupon.maxUses !== null) {
        const used = await coupons.countActiveUses(coupon.id);
        if (used >= coupon.maxUses) {
          throw new CouponRejectedError("exhausted");
        }
      }

      // Customer audience & per-customer limit
      let needsPhone = false;
      let customerMaxUses: number | null = coupon.maxUsesPerCustomer;
      if (!input.phone) {
        needsPhone = coupon.audience === "linked" || coupon.maxUsesPerCustomer !== null;
      } else {
        const link = await coupons.findCustomerLink(coupon.id, input.phone);
        if (coupon.audience === "linked" && !link) {
          throw new CouponRejectedError("not_linked");
        }
        if (coupon.maxUsesPerCustomer !== null) {
          customerMaxUses = coupon.maxUsesPerCustomer + (link?.extraUses ?? 0);
          const customerUsed = await coupons.countActiveUsesByPhone(coupon.id, input.phone);
          if (customerUsed >= customerMaxUses) {
            throw new CouponRejectedError("customer_limit");
          }
        }
      }

      // Minimum order (compared against subtotal before discount)
      if (coupon.minOrderCents !== null && input.subtotalCents < coupon.minOrderCents) {
        throw new CouponRejectedError("below_minimum", { minOrderCents: coupon.minOrderCents });
      }

      // Scope & discount
      let targetProductIds: string[] = [];
      let targetCategoryIds: string[] = [];
      if (coupon.scope === "items") {
        const allTargets = await coupons.listTargetsByCoupon(coupon.id);
        const localeTargets = allTargets.filter((t) => t.restaurantId === input.restaurantId);
        targetProductIds = localeTargets.map((t) => t.productId).filter((id): id is string => id !== null);
        targetCategoryIds = localeTargets.map((t) => t.categoryId).filter((id): id is string => id !== null);
      }

      const calc = couponDiscount({
        coupon: {
          kind: coupon.kind as CouponKind,
          value: coupon.value,
          capCents: coupon.capCents,
          scope: coupon.scope as CouponScope,
          targetProductIds,
          targetCategoryIds,
        },
        lines: input.lines,
      });

      if (coupon.scope === "items" && calc.eligibleCents <= 0) {
        throw new CouponRejectedError("no_items");
      }

      return {
        coupon,
        discountCents: calc.discountCents,
        eligibleCents: calc.eligibleCents,
        needsPhone,
        customerMaxUses,
        lines: calc.lines.map((l) => ({
          productId: l.productId ?? "",
          eligible: l.eligible,
          discountCents: l.discountCents,
        })),
      };
    },

    toValidationResponse(evaluated: EvaluatedCoupon): CouponValidationResponse {
      return {
        valid: true,
        code: evaluated.coupon.code,
        summary: couponSummary({
          kind: evaluated.coupon.kind as CouponKind,
          value: evaluated.coupon.value,
          capCents: evaluated.coupon.capCents,
        }),
        scope: evaluated.coupon.scope as CouponScope,
        discountCents: evaluated.discountCents,
        eligibleCents: evaluated.eligibleCents,
        needsPhone: evaluated.needsPhone,
        lines: evaluated.lines,
      };
    },
  };
}

export type CouponsService = ReturnType<typeof createCouponsService>;

export function couponsServiceFor(db: D1Database): CouponsService {
  return createCouponsService({ coupons: createCouponsRepository(db) });
}
