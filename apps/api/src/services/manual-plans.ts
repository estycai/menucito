import {
  computeManualPaidUntil,
  formatFullDateAr,
  planLimitsFor,
  planName,
  SUPERADMIN_MESSAGES,
  type CreateManualPaymentInput,
  type ManualPaymentMethod,
  type ManualPaymentRecord,
  type PaidPlanId,
  type PlanId,
} from "@menucito/shared";
import type { ManualPaymentRow } from "../db/schema";
import { createBillingRepository, type BillingRepository } from "../repositories/billing";
import {
  createManualPaymentsRepository,
  type ManualPaymentsRepository,
} from "../repositories/manual-payments";
import { createRestaurantsRepository, type RestaurantsRepository } from "../repositories/restaurants";
import { auditServiceFor, type AuditService } from "./audit";
import { AccountNotFoundError, DomainError, MpSubscriptionActiveError } from "./errors";
import { restaurantsServiceFor } from "./restaurants";

export class InvalidManualPaymentError extends DomainError {
  readonly code = "INVALID_MANUAL_PAYMENT";
}

function formatArsCents(cents: number): string {
  const pesos = Math.round(cents / 100);
  return `$ ${new Intl.NumberFormat("es-AR").format(pesos)}`;
}

function formatManualPaymentDetail(input: {
  plan: PaidPlanId;
  extraLocales: number;
  paidUntil: Date;
  amountCents: number | null;
  method: ManualPaymentMethod;
}): string {
  const parts: string[] = [];
  const planPart =
    input.extraLocales > 0
      ? `${planName(input.plan)} + ${input.extraLocales} ${input.extraLocales === 1 ? "extra" : "extras"}`
      : planName(input.plan);
  parts.push(planPart);
  parts.push(`hasta ${formatFullDateAr(input.paidUntil)}`);
  if (input.amountCents !== null) parts.push(formatArsCents(input.amountCents));
  parts.push(input.method === "cash" ? "efectivo" : "transferencia");
  return parts.join(" · ");
}

export function toManualPaymentRecord(row: ManualPaymentRow): ManualPaymentRecord {
  return {
    id: row.id,
    plan: row.plan as PaidPlanId,
    extraLocales: row.extraLocales,
    periodStart: row.periodStart.toISOString(),
    paidUntil: row.paidUntil.toISOString(),
    method: row.method as ManualPaymentMethod,
    amountCents: row.amountCents,
    note: row.note,
    createdByEmail: row.createdByEmail,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface ManualPlansDeps {
  manualPayments: ManualPaymentsRepository;
  billing: Pick<BillingRepository, "findOpen">;
  restaurants: Pick<RestaurantsRepository, "findAccountById">;
  setAccountPlan(accountId: string, plan: PlanId, options?: { force?: boolean }): Promise<void>;
  audit: AuditService;
  now?: () => Date;
  generateId?: () => string;
}

export function createManualPlansService(deps: ManualPlansDeps) {
  const now = deps.now ?? (() => new Date());
  const generateId = deps.generateId ?? (() => crypto.randomUUID());

  return {
    async recordPayment(
      accountId: string,
      input: CreateManualPaymentInput,
      actorEmail: string,
    ): Promise<ManualPaymentRecord> {
      const account = await deps.restaurants.findAccountById(accountId);
      if (!account) throw new AccountNotFoundError();

      const openMp = await deps.billing.findOpen(accountId);
      if (openMp) throw new MpSubscriptionActiveError();

      if (input.extraLocales > 0 && !planLimitsFor(input.plan).extraLocales) {
        throw new InvalidManualPaymentError(SUPERADMIN_MESSAGES.extraLocalesProOnly);
      }

      const at = now();
      const computed = computeManualPaidUntil({
        currentPaidUntil: account.manualPaidUntil,
        now: at,
        period: input.period,
      });
      if (!computed) {
        throw new InvalidManualPaymentError(SUPERADMIN_MESSAGES.dateMustBeAfterBase);
      }

      const extraLocales = planLimitsFor(input.plan).extraLocales ? input.extraLocales : 0;
      const amountCents = input.amountCents ?? null;
      const note = input.note ?? null;

      const created = await deps.manualPayments.recordPaymentAndUpdateAccount(
        {
          id: generateId(),
          accountId,
          plan: input.plan,
          extraLocales,
          periodStart: computed.periodStart,
          paidUntil: computed.paidUntil,
          method: input.method,
          amountCents,
          note,
          createdByEmail: actorEmail,
          createdAt: at,
        },
        {
          manualPaidUntil: computed.paidUntil,
          extraLocales,
          updatedAt: at,
        },
      );

      // `setAccountPlan` runs its own D1 batch to resume/pause locales and members according to the new cap,
      // so it runs immediately after the payment + account update batch.
      await deps.setAccountPlan(accountId, input.plan, { force: true });

      const detail = formatManualPaymentDetail({
        plan: input.plan,
        extraLocales,
        paidUntil: computed.paidUntil,
        amountCents,
        method: input.method,
      });

      await deps.audit.record({
        origin: "panel",
        actorEmail,
        accountId,
        action: "manual_payment.create",
        label: "Marcó como pagado",
        detail,
        result: "ok",
        status: 201,
        at,
      });

      return toManualPaymentRecord(created);
    },
  };
}

export type ManualPlansService = ReturnType<typeof createManualPlansService>;

export function manualPlansServiceFor(d1: D1Database): ManualPlansService {
  const restaurantsService = restaurantsServiceFor(d1);
  return createManualPlansService({
    manualPayments: createManualPaymentsRepository(d1),
    billing: createBillingRepository(d1),
    restaurants: createRestaurantsRepository(d1),
    setAccountPlan: (accountId, plan, options) => restaurantsService.setAccountPlan(accountId, plan, options),
    audit: auditServiceFor(d1),
  });
}
