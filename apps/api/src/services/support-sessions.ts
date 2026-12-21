import {
  SUPPORT_GRANT_TTL_MS,
  SUPPORT_SESSION_TTL_MS,
  type SuperadminSupportSession,
} from "@menucito/shared";
import type { SupportSessionRow } from "../db/schema";
import {
  createSupportSessionsRepository,
  type SupportSessionsRepository,
} from "../repositories/support-sessions";
import { auditServiceFor, type AuditService } from "./audit";
import { RestaurantNotFoundError, SupportSessionNotFoundError } from "./errors";

export async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomTokenBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function toDto(record: { session: SupportSessionRow; restaurantName: string; accountName: string }): SuperadminSupportSession {
  return {
    id: record.session.id,
    accountId: record.session.accountId,
    accountName: record.accountName,
    restaurantId: record.session.restaurantId,
    restaurantName: record.restaurantName,
    actorEmail: record.session.actorEmail,
    createdAt: record.session.createdAt.toISOString(),
    expiresAt: (record.session.expiresAt ?? record.session.grantExpiresAt).toISOString(),
  };
}

export interface SupportSessionsDeps {
  repo: SupportSessionsRepository;
  audit: AuditService;
  appOrigin: string;
  now?: () => Date;
  generateId?: () => string;
  generateToken?: () => string;
}

export function createSupportSessionsService(deps: SupportSessionsDeps) {
  const now = deps.now ?? (() => new Date());
  const generateId = deps.generateId ?? (() => crypto.randomUUID());
  const generateToken = deps.generateToken ?? (() => randomTokenBase64Url(32));

  async function ensureSupportMember(accountId: string, at: Date) {
    const existing = await deps.repo.findSupportMember(accountId);
    if (existing) return existing;
    const roleId = await deps.repo.findSystemRoleId(accountId);
    if (!roleId) throw new RestaurantNotFoundError();
    return deps.repo.createSupportMember({
      userId: generateId(),
      memberId: generateId(),
      accountId,
      roleId,
      email: `soporte+${accountId}@soporte.salecomanda.invalid`,
      now: at,
    });
  }

  return {
    async createGrant(restaurantId: string, actorEmail: string): Promise<{ id: string; enterUrl: string }> {
      const restaurant = await deps.repo.findRestaurant(restaurantId);
      if (!restaurant) throw new RestaurantNotFoundError();

      const at = now();
      await ensureSupportMember(restaurant.accountId, at);

      const rawToken = generateToken();
      const grantTokenHash = await sha256Hex(rawToken);
      const id = generateId();
      const grantExpiresAt = new Date(at.getTime() + SUPPORT_GRANT_TTL_MS);

      await deps.repo.insert({
        id,
        accountId: restaurant.accountId,
        restaurantId: restaurant.id,
        actorEmail,
        grantTokenHash,
        grantExpiresAt,
        sessionId: null,
        expiresAt: null,
        revokedAt: null,
        createdAt: at,
      });

      await deps.audit.record({
        origin: "panel",
        actorEmail,
        accountId: restaurant.accountId,
        restaurantId: restaurant.id,
        supportSessionId: id,
        action: "support.enter",
        label: `Entró como soporte · ${restaurant.name}`,
        result: "ok",
        status: 201,
        at,
      });

      const base = deps.appOrigin.replace(/\/+$/, "");
      return {
        id,
        enterUrl: `${base}/api/support/enter?token=${encodeURIComponent(rawToken)}`,
      };
    },

    async listActive(accountId?: string): Promise<SuperadminSupportSession[]> {
      const records = await deps.repo.listActive(now(), accountId);
      return records.map(toDto);
    },

    async revoke(id: string, actorEmail: string): Promise<void> {
      const existing = await deps.repo.findById(id);
      if (!existing) throw new SupportSessionNotFoundError();

      const at = now();
      await deps.repo.revoke(existing.id, existing.sessionId, at);

      await deps.audit.record({
        origin: "panel",
        actorEmail,
        accountId: existing.accountId,
        restaurantId: existing.restaurantId,
        supportSessionId: existing.id,
        action: "support.revoke",
        label: "Cortó sesión de soporte",
        result: "ok",
        status: 204,
        at,
      });
    },

    /**
     * Validates a single-use grant token for `/api/support/enter`. Returns `null` when invalid,
     * already used, revoked, or expired.
     */
    async resolveValidGrant(rawToken: string): Promise<{
      grant: SupportSessionRow;
      supportUserId: string;
      expiresAt: Date;
    } | null> {
      const trimmed = rawToken.trim();
      if (!trimmed) return null;
      const hash = await sha256Hex(trimmed);
      const grant = await deps.repo.findByGrantHash(hash);
      const at = now();
      if (!grant || grant.sessionId !== null || grant.revokedAt !== null) return null;
      if (grant.grantExpiresAt.getTime() <= at.getTime()) return null;

      const member = await deps.repo.findSupportMember(grant.accountId);
      if (!member) return null;

      return {
        grant,
        supportUserId: member.userId,
        expiresAt: new Date(at.getTime() + SUPPORT_SESSION_TTL_MS),
      };
    },

    async claimGrant(grantId: string, sessionId: string, expiresAt: Date): Promise<boolean> {
      return deps.repo.claimGrant(grantId, sessionId, expiresAt);
    },

    async findActiveBySessionId(sessionId: string): Promise<SupportSessionRow | null> {
      return deps.repo.findActiveBySessionId(sessionId, now());
    },
  };
}

export type SupportSessionsService = ReturnType<typeof createSupportSessionsService>;

export function supportSessionsServiceFor(d1: D1Database, appOrigin: string): SupportSessionsService {
  return createSupportSessionsService({
    repo: createSupportSessionsRepository(d1),
    audit: auditServiceFor(d1),
    appOrigin,
  });
}
