import {
  planLimitsFor,
  SUPERADMIN_MESSAGES,
  type CreateMemberInput,
  type Member,
  type MemberList,
  type MemberListQuery,
  type UpdateMemberInput,
} from "@menucito/shared";
import { createAuthAdmin, EmailAlreadyRegisteredError, type AuthAdmin } from "../auth-admin";
import type { Env } from "../env";
import { UniqueViolationError } from "../repositories/errors";
import { createMembersRepository, type MemberChanges, type MemberRecord, type MembersRepository } from "../repositories/members";
import { createOrdersRepository, type OrdersRepository } from "../repositories/orders";
import { createRestaurantsRepository, type RestaurantsRepository } from "../repositories/restaurants";
import { createRolesRepository, type RolesRepository } from "../repositories/roles";
import {
  EmailInUseError,
  MemberHasHistoryError,
  MemberNotFoundError,
  OwnerImmutableError,
  PlanFeatureError,
  PlanLimitError,
  RestaurantNotFoundError,
  SupportForbiddenError,
  ValidationError,
} from "./errors";

const fullName = (firstName: string, lastName: string) => `${firstName} ${lastName}`.trim();

function toMember({ member, role, email, restaurantIds }: MemberRecord): Member {
  return {
    id: member.id,
    firstName: member.firstName,
    lastName: member.lastName,
    email,
    phone: member.phone,
    role: { id: role.id, name: role.name, active: role.active },
    isCourier: member.isCourier,
    isOwner: member.isOwner,
    allLocales: member.allLocales,
    restaurantIds: member.allLocales ? [] : restaurantIds,
    active: member.active,
    createdAt: member.createdAt.toISOString(),
  };
}

export interface MembersDependencies {
  members: MembersRepository;
  roles: RolesRepository;
  restaurants: Pick<RestaurantsRepository, "listByAccount" | "findAccountById">;
  authAdmin: AuthAdmin;
  /** Only used to know whether a member has orders assigned before deleting it. */
  orders: Pick<OrdersRepository, "countByCourier">;
  now?: () => Date;
  generateId?: () => string;
}

/**
 * People with access to an owner account (owner only). Every method takes the signed-in owner's
 * `accountId`; an id from another account is a 404. Inputs must already be validated with the shared schemas.
 */
export function createMembersService({
  members,
  roles,
  restaurants,
  authAdmin,
  orders,
  now = () => new Date(),
  generateId = () => crypto.randomUUID(),
}: MembersDependencies) {
  async function recordOf(accountId: string, id: string): Promise<MemberRecord> {
    const record = await members.find(accountId, id);
    if (!record) throw new MemberNotFoundError();
    return record;
  }

  /** A role that can be assigned: of this account, active and not the system role. */
  async function assertAssignable(accountId: string, roleId: string): Promise<void> {
    const record = await roles.find(accountId, roleId);
    if (!record || record.role.isSystem || !record.role.active) {
      throw new ValidationError("roleId: elegí un rol activo de tu cuenta");
    }
  }

  /** Every locale id must belong to this owner's account; otherwise 404 (never reveal another account's ids). */
  async function assertAccountLocales(accountId: string, restaurantIds: readonly string[]): Promise<void> {
    if (restaurantIds.length === 0) return;
    const owned = new Set((await restaurants.listByAccount(accountId)).map((locale) => locale.id));
    if (restaurantIds.some((id) => !owned.has(id))) throw new RestaurantNotFoundError();
  }

  /** Never touches the owner's role, locales, active flag, password or deletion. */
  function assertNotOwner(record: MemberRecord, actorIsSupport = false): void {
    if (record.member.isOwner) {
      if (actorIsSupport) throw new SupportForbiddenError(SUPERADMIN_MESSAGES.supportOwnerForbidden);
      throw new OwnerImmutableError();
    }
  }

  /** Never allows any mutation on the hidden support member. */
  function assertNotSupport(record: MemberRecord, actorIsSupport = false): void {
    if (record.member.isSupport) {
      if (actorIsSupport) throw new SupportForbiddenError();
      throw new MemberNotFoundError();
    }
  }

  /** 403 `PLAN_LIMIT` when one more active member would go over the plan's `maxMembers` (owner included). */
  async function assertMemberRoom(accountId: string): Promise<void> {
    const account = await restaurants.findAccountById(accountId);
    const max = planLimitsFor(account?.plan ?? "").maxMembers;
    if (max === null) return;
    if ((await members.countActive(accountId)) >= max) {
      throw new PlanLimitError(`Tu plan permite hasta ${max} ${max === 1 ? "usuario" : "usuarios"}`, "members");
    }
  }

  /** 403 `PLAN_FEATURE` when marking someone as courier on a plan without couriers (spec 25). */
  async function assertCouriersFeature(accountId: string): Promise<void> {
    const account = await restaurants.findAccountById(accountId);
    if (!planLimitsFor(account?.plan ?? "").couriers) {
      throw new PlanFeatureError("Los repartidores están disponibles desde el plan Común");
    }
  }

  return {
    async list(accountId: string, query: MemberListQuery): Promise<MemberList> {
      const { records, total } = await members.list(accountId, query);
      return { members: records.map(toMember), page: query.page, limit: query.limit, total };
    },

    /**
     * Creates the account (verified email, password, no email sent) and then the member + locale links.
     * The two writes are not atomic (Better Auth writes on its own), so when the member insert fails
     * the user account is deleted again instead of staying as a loose user that blocks the email.
     */
    async create(accountId: string, input: CreateMemberInput): Promise<Member> {
      await assertMemberRoom(accountId);
      if (input.isCourier) await assertCouriersFeature(accountId);
      await assertAssignable(accountId, input.roleId);
      if (!input.allLocales) await assertAccountLocales(accountId, input.restaurantIds);

      let userId: string;
      try {
        ({ userId } = await authAdmin.createCredentialUser({
          name: fullName(input.firstName, input.lastName),
          email: input.email,
          password: input.password,
        }));
      } catch (error) {
        if (error instanceof EmailAlreadyRegisteredError) throw new EmailInUseError();
        throw error;
      }

      const at = now();
      try {
        const record = await members.insert(
          {
            id: generateId(),
            accountId,
            userId,
            roleId: input.roleId,
            firstName: input.firstName,
            lastName: input.lastName,
            phone: input.phone,
            isOwner: false,
            isCourier: input.isCourier,
            allLocales: input.allLocales,
            active: true,
            createdAt: at,
            updatedAt: at,
          },
          input.allLocales ? [] : input.restaurantIds,
        );
        return toMember(record);
      } catch (error) {
        await authAdmin.deleteUser(userId).catch((cleanupError: unknown) => {
          console.error("[members] could not delete the account after a failed member insert", cleanupError);
        });
        if (error instanceof UniqueViolationError) throw new EmailInUseError();
        throw error;
      }
    },

    /** The owner's name, phone and courier flag can change; its role and locales cannot. */
    async update(accountId: string, id: string, input: UpdateMemberInput, options: { actorIsSupport?: boolean } = {}): Promise<Member> {
      const actorIsSupport = options.actorIsSupport ?? false;
      const current = await recordOf(accountId, id);
      assertNotSupport(current, actorIsSupport);
      if (input.isCourier === true && !current.member.isCourier) await assertCouriersFeature(accountId);
      if (input.roleId !== undefined && input.roleId !== current.role.id) {
        assertNotOwner(current, actorIsSupport);
        await assertAssignable(accountId, input.roleId);
      }

      let nextRestaurantIds: readonly string[] | undefined;
      if (input.allLocales !== undefined || input.restaurantIds !== undefined) {
        assertNotOwner(current, actorIsSupport);
        const nextAllLocales = input.allLocales ?? current.member.allLocales;
        if (nextAllLocales) {
          nextRestaurantIds = [];
        } else if (input.restaurantIds !== undefined) {
          await assertAccountLocales(accountId, input.restaurantIds);
          nextRestaurantIds = input.restaurantIds;
        } else if (current.member.allLocales) {
          nextRestaurantIds = [];
        }
      }

      const changes: MemberChanges = {
        ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
        ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.roleId !== undefined ? { roleId: input.roleId } : {}),
        ...(input.isCourier !== undefined ? { isCourier: input.isCourier } : {}),
        ...(input.allLocales !== undefined ? { allLocales: input.allLocales } : {}),
      };

      const updated = await members.update(accountId, id, changes, nextRestaurantIds, now());
      if (!updated) throw new MemberNotFoundError();

      const nameChanged =
        updated.member.firstName !== current.member.firstName || updated.member.lastName !== current.member.lastName;
      if (nameChanged) {
        await authAdmin.renameUser(updated.member.userId, fullName(updated.member.firstName, updated.member.lastName));
      }
      return toMember(updated);
    },

    /** Deactivating also deletes the sessions, so access stops now; reactivating does not bring them back. */
    async setActive(accountId: string, id: string, active: boolean, options: { actorIsSupport?: boolean } = {}): Promise<Member> {
      const actorIsSupport = options.actorIsSupport ?? false;
      const current = await recordOf(accountId, id);
      assertNotSupport(current, actorIsSupport);
      assertNotOwner(current, actorIsSupport);
      if (active && !current.member.active) await assertMemberRoom(accountId);
      const updated = await members.update(accountId, id, { active, planPausedAt: null }, undefined, now());
      if (!updated) throw new MemberNotFoundError();
      if (!active) await authAdmin.revokeSessions(updated.member.userId);
      return toMember(updated);
    },

    /** Sets a new password for the person and signs them out everywhere. */
    async setPassword(accountId: string, id: string, password: string, options: { actorIsSupport?: boolean } = {}): Promise<void> {
      const actorIsSupport = options.actorIsSupport ?? false;
      const current = await recordOf(accountId, id);
      assertNotSupport(current, actorIsSupport);
      assertNotOwner(current, actorIsSupport);
      await authAdmin.setPassword(current.member.userId, password);
      await authAdmin.revokeSessions(current.member.userId);
    },

    /**
     * Deletes the account first: the member row, locale links, sessions and credentials all cascade
     * from it. A member with orders assigned in any locale is kept for the history (409).
     */
    async remove(accountId: string, id: string, options: { actorIsSupport?: boolean } = {}): Promise<void> {
      const actorIsSupport = options.actorIsSupport ?? false;
      const current = await recordOf(accountId, id);
      assertNotSupport(current, actorIsSupport);
      assertNotOwner(current, actorIsSupport);
      if ((await orders.countByCourier(id)) > 0) throw new MemberHasHistoryError();
      await authAdmin.deleteUser(current.member.userId);
      // Safety net in case the cascade did not remove the row (it is a no-op when it did).
      await members.delete(accountId, id);
    },
  };
}

export type MembersService = ReturnType<typeof createMembersService>;

/** Wires the service with D1 and Better Auth's internal context (`env` is the Worker's bindings). */
export async function membersServiceFor(env: Env): Promise<MembersService> {
  return createMembersService({
    members: createMembersRepository(env.DB),
    roles: createRolesRepository(env.DB),
    restaurants: createRestaurantsRepository(env.DB),
    authAdmin: await createAuthAdmin(env),
    orders: createOrdersRepository(env.DB),
  });
}
