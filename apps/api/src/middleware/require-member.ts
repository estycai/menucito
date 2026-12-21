import { createMiddleware } from "hono/factory";
import type { MiddlewareHandler } from "hono";
import {
  ALL_PERMISSIONS,
  hasPermission,
  normalizePermissions,
  SUPERADMIN_MESSAGES,
  SUPPORT_PERMISSIONS,
  type ApiErrorBody,
  type PermissionKey,
} from "@menucito/shared";
import type { AppEnv } from "../env";
import { createMembersRepository } from "../repositories/members";
import { createSupportSessionsRepository } from "../repositories/support-sessions";
import { captureBeforeSupportWrite, recordSupportWrite } from "../services/support-audit";

/**
 * What a route declares about who may call it. Every route of the owner's API carries exactly one of
 * these (`test/route-guards.test.ts` walks the registered routes and fails when one does not).
 */
export type RouteGuard =
  | { kind: "permission"; permission: PermissionKey }
  | { kind: "owner" }
  /** Any member, with no permission needed (`GET /api/restaurants/me`: the admin needs it to know what the user can do). */
  | { kind: "member" }
  /** A member marked as a courier (`is_courier`), active: "Mis repartos" needs no permission (decision 10). */
  | { kind: "courier" }
  /** Superadmin panel API (`/api/superadmin/*`, spec 27). */
  | { kind: "superadmin" };

type GuardedMiddleware = MiddlewareHandler<AppEnv> & { guard: RouteGuard };

/** Reads the guard a route middleware was declared with; `undefined` for any other handler. */
export function guardOf(handler: unknown): RouteGuard | undefined {
  return typeof handler === "function" ? (handler as Partial<GuardedMiddleware>).guard : undefined;
}

const forbidden = (c: Parameters<MiddlewareHandler<AppEnv>>[0], code: string, message: string, permission?: PermissionKey) =>
  c.json<ApiErrorBody>({ error: { code, message, ...(permission ? { permission } : {}) } }, 403);

/**
 * Loads the member behind the session (after `requireSession`) and resolves the active locale from
 * `X-Restaurant-Id` (or the first accessible locale ordered by creation date when absent).
 *
 * - User with no membership: 404 `RESTAURANT_NOT_FOUND` (onboarding).
 * - Member with no locales assigned: 403 `NO_LOCALES` (or 403 `MEMBER_INACTIVE` if deactivated).
 * - `X-Restaurant-Id` pointing to a locale the member cannot access or from another account:
 *   404 `RESTAURANT_NOT_FOUND`, never 403.
 */
export const requireMember = createMiddleware<AppEnv>(async (c, next) => {
  const access = await createMembersRepository(c.env.DB).findAccessByUserId(c.get("userId"));
  if (!access) {
    return c.json<ApiErrorBody>({ error: { code: "RESTAURANT_NOT_FOUND", message: "Todavía no tenés un local" } }, 404);
  }
  const { member, role, locales } = access;
  if (locales.length === 0) {
    if (!member.active) return forbidden(c, "MEMBER_INACTIVE", INACTIVE_MESSAGE);
    return forbidden(c, "NO_LOCALES", "No tenés locales asignados. Hablá con el dueño.");
  }

  const requestedId = c.req.header("X-Restaurant-Id")?.trim();
  const activeLocale = requestedId ? locales.find((locale) => locale.id === requestedId) : locales[0];
  if (!activeLocale) {
    return c.json<ApiErrorBody>({ error: { code: "RESTAURANT_NOT_FOUND", message: "Local no encontrado" } }, 404);
  }

  let supportSession: AppEnv["Variables"]["member"]["supportSession"];
  if (member.isSupport) {
    const activeSupport = await createSupportSessionsRepository(c.env.DB).findActiveBySessionId(
      c.get("sessionId"),
      new Date(),
    );
    if (!activeSupport || !activeSupport.expiresAt) {
      return c.json<ApiErrorBody>(
        { error: { code: "UNAUTHORIZED", message: SUPERADMIN_MESSAGES.supportSessionExpired } },
        401,
      );
    }
    supportSession = {
      id: activeSupport.id,
      actorEmail: activeSupport.actorEmail,
      expiresAt: activeSupport.expiresAt,
      restaurantId: activeSupport.restaurantId,
    };
  }

  const permissions = member.isSupport
    ? [...SUPPORT_PERMISSIONS]
    : member.isOwner
      ? [...ALL_PERMISSIONS]
      : role.active
        ? normalizePermissions(access.permissions)
        : [];
  const memberContext: AppEnv["Variables"]["member"] = {
    memberId: member.id,
    userId: member.userId,
    accountId: member.accountId,
    restaurantId: activeLocale.id,
    localePaused: activeLocale.paused,
    isOwner: member.isOwner,
    isCourier: member.isCourier,
    isSupport: member.isSupport,
    supportSession,
    allLocales: member.allLocales,
    active: member.active,
    permissions,
    role: { id: role.id, name: role.name, active: role.active },
  };
  c.set("member", memberContext);

  if (memberContext.isSupport && !READ_METHODS.has(c.req.method)) {
    const capture = await captureBeforeSupportWrite(c, memberContext);
    await next();
    await recordSupportWrite(c, memberContext, capture);
    return;
  }

  await next();
});

function guarded(guard: RouteGuard, check: MiddlewareHandler<AppEnv>): GuardedMiddleware {
  return Object.assign(createMiddleware<AppEnv>(check), { guard });
}

const INACTIVE_MESSAGE = "Tu usuario está desactivado. Hablá con el dueño del local.";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * A paused locale (plan downgrade) is read-only: any write is 403 `LOCAL_PAUSED`. It is checked in the guards
 * every route must declare, so no route has to remember it. Owner-only routes (plan, users, roles) skip it
 * because they do not depend on the locale. `allowWhenPaused` lets a route finish what was in progress.
 */
function pausedWrite(c: Parameters<MiddlewareHandler<AppEnv>>[0], allowWhenPaused: boolean): boolean {
  return c.get("member").localePaused && !allowWhenPaused && !READ_METHODS.has(c.req.method);
}

const pausedResponse = (c: Parameters<MiddlewareHandler<AppEnv>>[0]) =>
  forbidden(c, "LOCAL_PAUSED", "Este local está pausado. Pasá a Pro para reactivarlo.");

/** 403 `MEMBER_INACTIVE` for a deactivated member, 403 `FORBIDDEN` (with the key) when the permission is missing. */
export function requirePermission(permission: PermissionKey, options: { allowWhenPaused?: boolean } = {}): GuardedMiddleware {
  return guarded({ kind: "permission", permission }, async (c, next) => {
    const member = c.get("member");
    if (!member.active) return forbidden(c, "MEMBER_INACTIVE", INACTIVE_MESSAGE);
    if (!hasPermission(member, permission)) {
      return forbidden(c, "FORBIDDEN", "No tenés permiso para hacer esto", permission);
    }
    if (pausedWrite(c, options.allowWhenPaused ?? false)) return pausedResponse(c);
    await next();
  });
}

const isPlanOrBillingPath = (path: string) =>
  path === "/api/restaurants/me/plan" || path === "/api/billing" || path.startsWith("/api/billing/");

/** Owner-only routes (users, roles, plan): not a permission anyone can be given. */
export const requireOwner: GuardedMiddleware = guarded({ kind: "owner" }, async (c, next) => {
  const member = c.get("member");
  if (!member.active) return forbidden(c, "MEMBER_INACTIVE", INACTIVE_MESSAGE);
  if (member.isSupport) {
    if (isPlanOrBillingPath(c.req.path)) {
      return forbidden(c, "SUPPORT_FORBIDDEN", SUPERADMIN_MESSAGES.supportForbidden);
    }
    await next();
    return;
  }
  if (!member.isOwner) return forbidden(c, "OWNER_ONLY", "Solo el dueño del local puede hacer esto");
  await next();
});

/** Declares that any member may call the route (even an inactive one or one with an inactive role). */
export const allowAnyMember: GuardedMiddleware = guarded({ kind: "member" }, async (_c, next) => {
  await next();
});

/** "Mis repartos": the member must be active and marked as a courier. The mark, not a permission, enables it. */
export const requireCourier: GuardedMiddleware = guarded({ kind: "courier" }, async (c, next) => {
  const member = c.get("member");
  if (!member.active) return forbidden(c, "MEMBER_INACTIVE", INACTIVE_MESSAGE);
  if (!member.isCourier) return forbidden(c, "NOT_A_COURIER", "No estás marcado como repartidor");
  if (pausedWrite(c, false)) return pausedResponse(c);
  await next();
});
