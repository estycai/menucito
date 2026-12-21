import {
  isManualPlanExpiringSoon,
  isPaidActive,
  maxLocalesFor,
  type AccountBillingSource,
  type SuperadminAccountDetail,
  type SuperadminAccountList,
  type SuperadminAccountsQuery,
  type SuperadminAccountSummary,
} from "@menucito/shared";
import type { OwnerAccountRow, SubscriptionRow } from "../db/schema";
import { createManualPaymentsRepository, type ManualPaymentsRepository } from "../repositories/manual-payments";
import { createSuperadminRepository, type SuperadminRepository } from "../repositories/superadmin";
import { AccountNotFoundError } from "./errors";
import { toManualPaymentRecord } from "./manual-plans";
import { supportSessionsServiceFor, type SupportSessionsService } from "./support-sessions";

const isOpenMp = (status: string) => status === "pending" || status === "authorized" || status === "paused";

function resolveBillingState(
  account: OwnerAccountRow,
  latestSub: SubscriptionRow | null,
  now: Date,
): { billingSource: AccountBillingSource; effectivePaidUntil: Date | null; expiringSoon: boolean } {
  const manualActive = account.manualPaidUntil !== null && account.manualPaidUntil.getTime() > now.getTime();
  if (manualActive) {
    return {
      billingSource: "manual",
      effectivePaidUntil: account.manualPaidUntil,
      expiringSoon: isManualPlanExpiringSoon(account.manualPaidUntil, now),
    };
  }
  if (latestSub && (isOpenMp(latestSub.status) || isPaidActive(latestSub, now, 0))) {
    return {
      billingSource: "mp",
      effectivePaidUntil: latestSub.paidUntil,
      expiringSoon: isManualPlanExpiringSoon(latestSub.paidUntil, now),
    };
  }
  return { billingSource: "none", effectivePaidUntil: null, expiringSoon: false };
}

export interface SuperadminServiceDeps {
  repo: SuperadminRepository;
  manualPayments: ManualPaymentsRepository;
  supportSessions: Pick<SupportSessionsService, "listActive">;
  now?: () => Date;
}

export function createSuperadminService(deps: SuperadminServiceDeps) {
  const now = deps.now ?? (() => new Date());

  return {
    async listAccounts(query: SuperadminAccountsQuery): Promise<SuperadminAccountList> {
      const [accounts, locales, subscriptions] = await Promise.all([
        deps.repo.listAllAccounts(),
        deps.repo.listAllLocales(),
        deps.repo.listAllSubscriptions(),
      ]);
      const at = now();

      const localesByAccount = new Map<string, typeof locales>();
      for (const locale of locales) {
        const list = localesByAccount.get(locale.accountId) ?? [];
        list.push(locale);
        localesByAccount.set(locale.accountId, list);
      }

      // Subscriptions come newest-first; keep the most recent per account.
      const latestSubByAccount = new Map<string, SubscriptionRow>();
      for (const sub of subscriptions) {
        if (!latestSubByAccount.has(sub.accountId)) latestSubByAccount.set(sub.accountId, sub);
      }

      const allSummaries: SuperadminAccountSummary[] = accounts.map(({ account, ownerName, ownerEmail }) => {
        const accountLocales = localesByAccount.get(account.id) ?? [];
        const primary = accountLocales[0];
        const latestSub = latestSubByAccount.get(account.id) ?? null;
        const { billingSource, effectivePaidUntil, expiringSoon } = resolveBillingState(account, latestSub, at);
        return {
          id: account.id,
          name: primary?.name ?? ownerName,
          slug: primary?.slug ?? null,
          ownerName,
          ownerEmail,
          localesCount: accountLocales.length,
          pausedLocalesCount: accountLocales.filter((l) => l.paused).length,
          extraLocales: account.extraLocales,
          plan: account.plan,
          billingSource,
          effectivePaidUntil: effectivePaidUntil?.toISOString() ?? null,
          expiringSoon,
          createdAt: account.createdAt.toISOString(),
        };
      });

      const kpis = {
        totalAccounts: allSummaries.length,
        manualPaidAccounts: allSummaries.filter((a) => a.billingSource === "manual").length,
        expiringSoonAccounts: allSummaries.filter((a) => a.expiringSoon).length,
      };

      const search = query.q?.toLowerCase();
      const filtered = allSummaries.filter((summary) => {
        if (query.filter) {
          if (query.filter === "free" && summary.plan !== "free") return false;
          if (query.filter === "basic" && summary.plan !== "basic") return false;
          if (query.filter === "pro" && summary.plan !== "pro") return false;
          if (query.filter === "manual" && summary.billingSource !== "manual") return false;
          if (query.filter === "expiring" && !summary.expiringSoon) return false;
        }
        if (search) {
          const accountLocales = localesByAccount.get(summary.id) ?? [];
          const matchesOwner =
            summary.ownerEmail.toLowerCase().includes(search) || summary.ownerName.toLowerCase().includes(search);
          const matchesLocale = accountLocales.some(
            (l) => l.name.toLowerCase().includes(search) || l.slug.toLowerCase().includes(search),
          );
          if (!matchesOwner && !matchesLocale) return false;
        }
        return true;
      });

      const start = (query.page - 1) * query.limit;
      return {
        accounts: filtered.slice(start, start + query.limit),
        page: query.page,
        limit: query.limit,
        total: filtered.length,
        kpis,
      };
    },

    async getAccountDetail(accountId: string): Promise<SuperadminAccountDetail> {
      const found = await deps.repo.findAccountById(accountId);
      if (!found) throw new AccountNotFoundError();

      const [locales, latestSub, supportSessions, manualPayments] = await Promise.all([
        deps.repo.listLocalesByAccount(accountId),
        deps.repo.findLatestSubscription(accountId),
        deps.supportSessions.listActive(accountId),
        deps.manualPayments.listByAccount(accountId),
      ]);

      const at = now();
      const { account, ownerName, ownerEmail } = found;
      const { billingSource, expiringSoon } = resolveBillingState(account, latestSub, at);

      return {
        id: account.id,
        name: locales[0]?.name ?? ownerName,
        ownerName,
        ownerEmail,
        plan: account.plan,
        extraLocales: account.extraLocales,
        maxLocales: maxLocalesFor(account),
        manualPaidUntil: account.manualPaidUntil?.toISOString() ?? null,
        billingSource,
        expiringSoon,
        mpSubscription: latestSub
          ? {
              status: latestSub.status,
              plan: latestSub.plan,
              cycle: latestSub.cycle,
              paidUntil: latestSub.paidUntil?.toISOString() ?? null,
              isOpen: isOpenMp(latestSub.status),
            }
          : null,
        locales: locales.map((loc) => ({
          id: loc.id,
          name: loc.name,
          slug: loc.slug,
          paused: loc.paused,
          productsCount: loc.productsCount,
          createdAt: loc.createdAt.toISOString(),
        })),
        supportSessions,
        manualPayments: manualPayments.map(toManualPaymentRecord),
        createdAt: account.createdAt.toISOString(),
      };
    },
  };
}

export type SuperadminService = ReturnType<typeof createSuperadminService>;

export function superadminServiceFor(d1: D1Database, appOrigin: string): SuperadminService {
  return createSuperadminService({
    repo: createSuperadminRepository(d1),
    manualPayments: createManualPaymentsRepository(d1),
    supportSessions: supportSessionsServiceFor(d1, appOrigin),
  });
}
