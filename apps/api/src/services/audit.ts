import {
  localDayRange,
  type AuditOrigin,
  type AuditResult,
  type SuperadminAuditEntry,
  type SuperadminAuditList,
  type SuperadminAuditQuery,
} from "@menucito/shared";
import { createSuperadminAuditRepository, type SuperadminAuditRepository } from "../repositories/superadmin-audit";

export interface RecordAuditInput {
  origin: AuditOrigin;
  actorEmail: string;
  accountId: string;
  restaurantId?: string | null;
  supportSessionId?: string | null;
  action: string;
  label: string;
  detail?: string | null;
  result: AuditResult;
  status: number;
  at?: Date;
}

function encodeCursor(at: Date, id: string): string {
  return `${at.getTime()}_${id}`;
}

function decodeCursor(raw: string | undefined): { at: number; id: string } | undefined {
  if (!raw) return undefined;
  const idx = raw.indexOf("_");
  if (idx <= 0) return undefined;
  const at = Number(raw.slice(0, idx));
  const id = raw.slice(idx + 1);
  if (!Number.isFinite(at) || !id) return undefined;
  return { at, id };
}

export function createAuditService(
  repo: SuperadminAuditRepository,
  now: () => Date = () => new Date(),
  generateId: () => string = () => crypto.randomUUID(),
) {
  return {
    async record(input: RecordAuditInput): Promise<void> {
      await repo.insert({
        id: generateId(),
        at: input.at ?? now(),
        origin: input.origin,
        actorEmail: input.actorEmail,
        accountId: input.accountId,
        restaurantId: input.restaurantId ?? null,
        supportSessionId: input.supportSessionId ?? null,
        action: input.action,
        label: input.label,
        detail: input.detail ?? null,
        result: input.result,
        status: input.status,
      });
    },

    async list(query: SuperadminAuditQuery): Promise<SuperadminAuditList> {
      const fromMs = query.from ? localDayRange(query.from)[0] : undefined;
      const cursor = decodeCursor(query.cursor);
      const { records, hasMore } = await repo.list({
        accountId: query.accountId,
        origin: query.origin,
        fromMs,
        cursor,
        limit: query.limit,
      });

      const entries: SuperadminAuditEntry[] = records.map(({ row, accountName, restaurantName }) => ({
        id: row.id,
        at: row.at.toISOString(),
        origin: row.origin as AuditOrigin,
        actorEmail: row.actorEmail,
        accountId: row.accountId,
        accountName,
        restaurantId: row.restaurantId,
        restaurantName,
        supportSessionId: row.supportSessionId,
        action: row.action,
        label: row.label,
        detail: row.detail,
        result: row.result as AuditResult,
        status: row.status,
      }));

      const last = records.at(-1);
      return {
        entries,
        nextCursor: hasMore && last ? encodeCursor(last.row.at, last.row.id) : null,
      };
    },
  };
}

export type AuditService = ReturnType<typeof createAuditService>;

export function auditServiceFor(d1: D1Database): AuditService {
  return createAuditService(createSuperadminAuditRepository(d1));
}
