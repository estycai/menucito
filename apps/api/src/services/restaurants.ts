import {
  checkSlug,
  maxLocalesFor,
  normalizeArWhatsapp,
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
} from "../repositories/restaurants";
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
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type AccessibleLocalesLoader = (memberId: string, accountId: string, allLocales: boolean) => Promise<LocaleSummary[]>;

export function createRestaurantsService(
  repository: RestaurantsRepository,
  /** Plan limits lookup; injectable so tests can simulate other plans. */
  limitsFor: (plan: string) => PlanLimits = planLimitsFor,
  loadAccessibleLocales?: AccessibleLocalesLoader,
  initialCopier?: InitialLocaleCopier,
) {
  return {
    /** The active locale plus member access, account quota and the locales this member can open. */
    async getMine(member: MemberContext): Promise<MyRestaurant> {
      const [row, account, allLocales] = await Promise.all([
        repository.findById(member.restaurantId),
        repository.findAccountById(member.accountId),
        repository.listByAccount(member.accountId),
      ]);
      if (!row || !account) throw new RestaurantNotFoundError();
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
      return {
        ...toRestaurant(row),
        access,
        locales,
        account: {
          plan: account.plan,
          maxLocales: maxLocalesFor(account),
          localesCount: allLocales.length,
        },
        isOwner: member.isOwner,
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
     * no-op. Existing products and locales are never touched on a downgrade.
     */
    async changePlan(accountId: string, restaurantId: string, plan: PlanId, options: { enabled: boolean }): Promise<Restaurant> {
      if (!options.enabled) throw new PlanSwitchDisabledError();
      const current = await repository.findById(restaurantId);
      if (!current || current.accountId !== accountId) throw new RestaurantNotFoundError();
      if (current.plan === plan) return toRestaurant(current);
      const updated = await repository.updatePlan(accountId, current.id, plan, new Date());
      if (!updated) throw new RestaurantNotFoundError();
      return toRestaurant(updated);
    },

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
    async createLocale(accountId: string, input: CreateLocaleInput): Promise<Restaurant> {
      const whatsapp = normalizeArWhatsapp(input.whatsapp);
      if (!whatsapp) throw new InvalidRestaurantError("Invalid WhatsApp number");

      const [account, currentCount] = await Promise.all([
        repository.findAccountById(accountId),
        repository.countByAccount(accountId),
      ]);
      if (!account) throw new RestaurantNotFoundError();

      const maxLocales = account.maxLocalesOverride ?? limitsFor(account.plan).maxLocales;
      if (maxLocales !== null && currentCount >= maxLocales) {
        throw new PlanLimitError(
          `Tu plan permite hasta ${maxLocales} ${maxLocales === 1 ? "local" : "locales"}`,
          "locales",
        );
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
  return createRestaurantsService(createRestaurantsRepository(db), planLimitsFor, membersRepo.listAccessibleLocales, copier);
}
