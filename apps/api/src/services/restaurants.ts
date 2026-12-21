import {
  checkSlug,
  isManualPlanExpiringSoon,
  localesUsage,
  localMonthStartMs,
  maxLocalesFor,
  normalizeArWhatsapp,
  pickLocalesToKeep,
  planLimitsFor,
  type Access,
  type CreateLocaleInput,
  type CreateRestaurantInput,
  type LocaleSummary,
  type MyRestaurant,
  type PlanId,
  type PlanLimits,
  type Restaurant,
  type SlugAvailability,
  type UpdateAppearanceInput,
} from "@menucito/shared";
import type { RestaurantRow } from "../db/schema";
import type { MemberContext } from "../env";
import { createMembersRepository } from "../repositories/members";
import {
  UniqueViolationError,
  createRestaurantsRepository,
  type RestaurantsRepository,
  type PlanChanges,
  type PlanMember,
} from "../repositories/restaurants";
import { createOrdersRepository } from "../repositories/orders";
import { DomainError, PlanFeatureError, PlanLimitError, RestaurantNotFoundError, ValidationError } from "./errors";
import { menuTransferServiceFor, type InitialLocaleCopier } from "./menu-transfer";

export class OwnerOnlyError extends DomainError {
  readonly code = "OWNER_ONLY";
  constructor() {
    super("Solo el dueño del local puede hacer esto");
  }
}

export class SlugTakenError extends DomainError {
  readonly code = "SLUG_TAKEN";
  constructor() {
    super("That slug is already in use");
  }
}

export class AlreadyHasRestaurantError extends DomainError {
  readonly code = "ALREADY_HAS_RESTAURANT";
  constructor() {
    super("You already have a restaurant");
  }
}

export class PlanSwitchDisabledError extends DomainError {
  readonly code = "PLAN_SWITCH_DISABLED";
  constructor() {
    super("Switching plans is not enabled in this environment");
  }
}

export class InvalidRestaurantError extends ValidationError {}

/** A downgrade would leave more active locales than the new plan allows: the owner must pick which ones stay. */
export class LocalesOverLimitError extends DomainError {
  readonly code = "LOCALES_OVER_LIMIT";
  override readonly details: Readonly<Record<string, unknown>>;
  constructor(locales: LocaleSummary[], maxLocales: number) {
    super(`Tu nuevo plan permite hasta ${maxLocales} ${maxLocales === 1 ? "local activo" : "locales activos"}. Elegí cuáles siguen activos.`);
    this.details = { locales, maxLocales };
  }
}

function toRestaurant(row: RestaurantRow): Restaurant {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    whatsapp: row.whatsapp,
    delivery: row.delivery,
    takeaway: row.takeaway,
    logoUrl: row.logoUrl,
    coverUrl: row.coverUrl,
    description: row.description,
    bgColor: row.bgColor,
    primaryColor: row.primaryColor,
    plan: row.plan,
    paused: row.pausedAt !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Which members a plan change deactivates or reactivates (spec 25). Over the new cap, the newest active members
 * are deactivated first, never the owner. With room, the ones a downgrade deactivated come back, oldest first.
 * `members` must come oldest first.
 */
export function memberPlanChanges(
  members: readonly PlanMember[],
  max: number | null,
): Pick<PlanChanges, "pauseMembers" | "resumeMembers"> {
  const active = members.filter((member) => member.active);
  const planPaused = members.filter((member) => !member.active && member.planPausedAt !== null);
  if (max !== null && active.length > max) {
    const removable = active.filter((member) => !member.isOwner).reverse();
    return { pauseMembers: removable.slice(0, active.length - max).map(({ id, userId }) => ({ id, userId })), resumeMembers: [] };
  }
  const room = max === null ? planPaused.length : max - active.length;
  return { pauseMembers: [], resumeMembers: planPaused.slice(0, Math.max(0, room)).map((member) => member.id) };
}

export type AccessibleLocalesLoader = (memberId: string, accountId: string, allLocales: boolean) => Promise<LocaleSummary[]>;

export function createRestaurantsService(
  repository: RestaurantsRepository,
  /** Plan limits lookup; injectable so tests can simulate other plans. */
  limitsFor: (plan: string) => PlanLimits = planLimitsFor,
  loadAccessibleLocales?: AccessibleLocalesLoader,
  initialCopier?: InitialLocaleCopier,
  options: {
    /** Online orders of a locale since a date (monthly cap of spec 25); without it `ordersThisMonth` is 0. */
    countOnlineSince?: (restaurantId: string, since: Date) => Promise<number>;
    now?: () => Date;
  } = {},
) {
  const now = options.now ?? (() => new Date());
  const service = {
    /** The active locale plus member access, account quota and the locales this member can open. */
    async getMine(member: MemberContext): Promise<MyRestaurant> {
      const [row, account, allLocales] = await Promise.all([
        repository.findById(member.restaurantId),
        repository.findAccountById(member.accountId),
        repository.listByAccount(member.accountId),
      ]);
      if (!row || !account) throw new RestaurantNotFoundError();
      const at = now();
      const ordersThisMonth = options.countOnlineSince
        ? await options.countOnlineSince(row.id, new Date(localMonthStartMs(at.getTime())))
        : 0;
      const locales =
        member.allLocales || !loadAccessibleLocales
          ? allLocales
          : await loadAccessibleLocales(member.memberId, member.accountId, false);
      const access: Access = {
        memberId: member.memberId,
        isOwner: member.isOwner,
        isCourier: member.isCourier,
        active: member.active,
        role: member.role,
        // An inactive member keeps no permissions in what the admin sees, whatever its role says.
        permissions: member.active ? [...member.permissions] : [],
      };
      const support =
        member.isSupport && member.supportSession
          ? {
              expiresAt: member.supportSession.expiresAt.toISOString(),
              restaurantName: row.name,
            }
          : null;
      const planExpiry =
        member.isOwner && !member.isSupport && account.manualPaidUntil && isManualPlanExpiringSoon(account.manualPaidUntil, at)
          ? {
              paidUntil: account.manualPaidUntil.toISOString(),
              source: "manual" as const,
            }
          : null;
      return {
        ...toRestaurant(row),
        access,
        locales,
        account: {
          plan: account.plan,
          extraLocales: account.extraLocales,
          maxLocales: maxLocalesFor(account),
          localesCount: allLocales.length,
          localesUsage: localesUsage(account, allLocales),
        },
        isOwner: member.isOwner,
        ordersThisMonth,
        maxMonthlyOrders: limitsFor(account.plan).maxMonthlyOrders,
        support,
        planExpiry,
      };
    },

    /** Colors need the `customColors` plan feature (403 even for `null`). */
    async updateAppearance(restaurantId: string, input: UpdateAppearanceInput): Promise<Restaurant> {
      const current = await repository.findById(restaurantId);
      if (!current) throw new RestaurantNotFoundError();

      if (input.bgColor !== undefined || input.primaryColor !== undefined) {
        if (!limitsFor(current.plan).customColors) {
          throw new PlanFeatureError("Custom colors are not included in your plan");
        }
      }

      const updated = await repository.updateAppearance(current.id, input, new Date());
      if (!updated) throw new RestaurantNotFoundError();
      return toRestaurant(updated);
    },

    async checkSlugAvailability(slug: string): Promise<SlugAvailability> {
      const problem = checkSlug(slug);
      if (problem) return { available: false, reason: problem };
      if (await repository.findBySlug(slug)) return { available: false, reason: "taken" };
      return { available: true };
    },

    /**
     * Sets the plan of the owner's account, for free. Only a testing aid until payments exist, so it
     * is refused with `PlanSwitchDisabledError` unless `options.enabled`. Choosing the current plan is a
     * no-op. Nothing is ever deleted: a downgrade that leaves more active locales than the new plan allows
     * needs `keepRestaurantIds` (409 `LOCALES_OVER_LIMIT` without it) and pauses the rest in the same batch
     * as the plan; an upgrade resumes the paused ones, oldest first, up to the new cap.
     */
    async changePlan(
      accountId: string,
      restaurantId: string,
      plan: PlanId,
      options: { enabled: boolean; keepRestaurantIds?: readonly string[] },
    ): Promise<Restaurant> {
      if (!options.enabled) throw new PlanSwitchDisabledError();
      const current = await repository.findById(restaurantId);
      if (!current || current.accountId !== accountId) throw new RestaurantNotFoundError();
      if (current.plan === plan) return toRestaurant(current);
      return toRestaurant(await applyAccountPlan(accountId, current.id, plan, options.keepRestaurantIds ?? null));
    },

    /**
     * Billing (21c) sets the plan of an account: an approved charge upgrades it, an expired subscription
     * drops it to free. Same rules as `changePlan`, but a downgrade over the locale cap keeps the oldest
     * active locales instead of asking. No-op when the plan is already `plan`.
     */
    async setAccountPlan(accountId: string, plan: PlanId, setOptions: { force?: boolean } = {}): Promise<void> {
      const [account, locales] = await Promise.all([repository.findAccountById(accountId), repository.listByAccount(accountId)]);
      if (!account || (!setOptions.force && account.plan === plan) || locales.length === 0) return;
      const max = maxLocalesFor({ ...account, plan });
      const active = locales.filter((locale) => !locale.paused);
      const keep = max !== null && active.length > max ? pickLocalesToKeep(active, max) : undefined;
      await applyAccountPlan(accountId, locales[0]!.id, plan, keep ?? null);
    },
  };

  async function applyAccountPlan(
    accountId: string,
    restaurantId: string,
    plan: PlanId,
    keepRestaurantIds: readonly string[] | null,
  ): Promise<RestaurantRow> {
    const [account, locales] = await Promise.all([repository.findAccountById(accountId), repository.listByAccount(accountId)]);
    if (!account) throw new RestaurantNotFoundError();
    const max = maxLocalesFor({ ...account, plan });
    const active = locales.filter((locale) => !locale.paused);

    let keep: string[];
    if (max !== null && active.length > max) {
      const requested = keepRestaurantIds;
      if (!requested) throw new LocalesOverLimitError(locales, max);
      const known = new Set(locales.map((locale) => locale.id));
      if (requested.length !== max || new Set(requested).size !== max || !requested.every((id) => known.has(id))) {
        throw new ValidationError(`keepRestaurantIds: elegí exactamente ${max} ${max === 1 ? "local" : "locales"} de tu cuenta`);
      }
      keep = [...requested];
    } else {
      const room = max === null ? null : max - active.length;
      keep = [...active.map((locale) => locale.id), ...pickLocalesToKeep(locales.filter((locale) => locale.paused), room)];
    }

    const kept = new Set(keep);
    const changes = {
      pause: active.filter((locale) => !kept.has(locale.id)).map((locale) => locale.id),
      resume: locales.filter((locale) => locale.paused && kept.has(locale.id)).map((locale) => locale.id),
    };
    const members = memberPlanChanges(await repository.listMembersForPlan(accountId), limitsFor(plan).maxMembers);
    const updated = await repository.updatePlan(accountId, restaurantId, plan, now(), { ...changes, ...members });
    if (!updated) throw new RestaurantNotFoundError();
    return updated;
  }

  return {
    ...service,

    /**
     * Onboarding: creates the owner's account and first locale. `input` must already be validated with
     * `createRestaurantSchema`. Slug and owner uniqueness are enforced by the database.
     */
    async create(ownerUserId: string, input: CreateRestaurantInput): Promise<Restaurant> {
      const whatsapp = normalizeArWhatsapp(input.whatsapp);
      if (!whatsapp) throw new InvalidRestaurantError("Invalid WhatsApp number");

      if ((await repository.findAccountByOwnerUserId(ownerUserId)) || (await repository.isMember(ownerUserId))) {
        throw new AlreadyHasRestaurantError();
      }

      const now = new Date();
      try {
        const row = await repository.insertFirst(ownerUserId, {
          id: crypto.randomUUID(),
          ownerId: ownerUserId,
          accountId: crypto.randomUUID(),
          slug: input.slug,
          name: input.name,
          whatsapp,
          delivery: input.delivery,
          takeaway: input.takeaway,
          createdAt: now,
          updatedAt: now,
        });
        return toRestaurant(row);
      } catch (error) {
        if (error instanceof UniqueViolationError) {
          throw error.column === "slug" ? new SlugTakenError() : new AlreadyHasRestaurantError();
        }
        throw error;
      }
    },

    /**
     * What `POST /api/restaurants` does for this user: `null` means onboarding (no account and no
     * membership yet); otherwise the owner's account id, where a new locale is added. Staff of an
     * account cannot add locales (403 `OWNER_ONLY`).
     */
    async creatorAccountOf(userId: string): Promise<string | null> {
      const account = await repository.findAccountByOwnerUserId(userId);
      if (account) return account.id;
      if (await repository.isMember(userId)) throw new OwnerOnlyError();
      return null;
    },

    /**
     * Adds a new empty locale to an existing owner account, enforcing `maxLocalesFor(account)`.
     * `input` must already be validated with `createLocaleSchema`.
     */
    async createLocale(
      accountId: string,
      input: CreateLocaleInput,
      /** Whether an extra Pro locale may be contracted: an authorized Pro subscription (21c) or `ALLOW_PLAN_SWITCH`. */
      extraLocales: { enabled: boolean } = { enabled: false },
    ): Promise<Restaurant> {
      const whatsapp = normalizeArWhatsapp(input.whatsapp);
      if (!whatsapp) throw new InvalidRestaurantError("Invalid WhatsApp number");

      const [account, currentCount] = await Promise.all([
        repository.findAccountById(accountId),
        repository.countByAccount(accountId),
      ]);
      if (!account) throw new RestaurantNotFoundError();

      const maxLocales = maxLocalesFor(account);
      let addsExtraLocale = false;
      if (maxLocales !== null && currentCount >= maxLocales) {
        // Pro can go over its included locales by contracting one more (spec 25), confirmed by the owner.
        const canBuyExtra =
          account.maxLocalesOverride === null && limitsFor(account.plan).extraLocales && extraLocales.enabled;
        if (!(canBuyExtra && input.addExtraLocale)) {
          throw new PlanLimitError(
            `Tu plan permite hasta ${maxLocales} ${maxLocales === 1 ? "local" : "locales"}`,
            "locales",
          );
        }
        addsExtraLocale = true;
      }

      if (input.copyFrom && initialCopier) {
        await initialCopier.validateBeforeCreate(accountId, account.plan, input.copyFrom);
      }

      const now = new Date();
      let row: RestaurantRow;
      try {
        row = await repository.insertAdditional({
          id: crypto.randomUUID(),
          ownerId: account.ownerUserId,
          accountId,
          slug: input.slug,
          name: input.name,
          whatsapp,
          delivery: true,
          takeaway: true,
          createdAt: now,
          updatedAt: now,
        });
      } catch (error) {
        if (error instanceof UniqueViolationError && error.column === "slug") throw new SlugTakenError();
        throw error;
      }

      if (addsExtraLocale) await repository.incrementExtraLocales(accountId, now);

      if (input.copyFrom && input.copyFrom.items.length > 0 && initialCopier) {
        await initialCopier.copyIntoNewLocale(input.copyFrom.restaurantId, row.id, input.copyFrom.items);
        row = (await repository.findById(row.id)) ?? row;
      }
      return toRestaurant(row);
    },
  };
}

export type RestaurantsService = ReturnType<typeof createRestaurantsService>;

/** Wires the service with its D1-backed repositories (and R2 media storage when `bucket` is passed). */
export function restaurantsServiceFor(db: D1Database, bucket?: R2Bucket): RestaurantsService {
  const membersRepo = createMembersRepository(db);
  const copier = bucket ? menuTransferServiceFor(db, bucket) : undefined;
  const ordersRepo = createOrdersRepository(db);
  return createRestaurantsService(createRestaurantsRepository(db), planLimitsFor, membersRepo.listAccessibleLocales, copier, {
    countOnlineSince: ordersRepo.countOnlineSince,
  });
}
