import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ApiErrorBody,
  AuditOrigin,
  CreateManualPaymentInput,
  ManualPaymentRecord,
  SuperadminAccountDetail,
  SuperadminAccountFilter,
  SuperadminAccountList,
  SuperadminAuditList,
  SuperadminSupportSession,
} from "@menucito/shared";

export class OpsApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function opsFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(path, { ...init, headers, credentials: "include" });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
    throw new OpsApiError(
      res.status,
      body?.error?.code ?? "HTTP_ERROR",
      body?.error?.message ?? `Error ${res.status}`,
    );
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const OPS_KEYS = {
  accounts: (params: { q?: string; filter?: SuperadminAccountFilter; page?: number }) =>
    ["ops", "accounts", params] as const,
  account: (id: string) => ["ops", "account", id] as const,
  sessions: ["ops", "support-sessions"] as const,
  audit: (params: { accountId?: string; origin?: AuditOrigin; from?: string; cursor?: string }) =>
    ["ops", "audit", params] as const,
};

export function useAccounts(params: { q?: string; filter?: SuperadminAccountFilter; page?: number }) {
  const sp = new URLSearchParams();
  if (params.q) sp.set("q", params.q);
  if (params.filter) sp.set("filter", params.filter);
  if (params.page && params.page > 1) sp.set("page", String(params.page));
  const qs = sp.toString();
  return useQuery({
    queryKey: OPS_KEYS.accounts(params),
    queryFn: () => opsFetch<SuperadminAccountList>(`/api/superadmin/accounts${qs ? `?${qs}` : ""}`),
  });
}

export function useAccountDetail(id: string) {
  return useQuery({
    queryKey: OPS_KEYS.account(id),
    queryFn: () => opsFetch<SuperadminAccountDetail>(`/api/superadmin/accounts/${encodeURIComponent(id)}`),
    enabled: Boolean(id),
  });
}

export function useSupportSessions() {
  return useQuery({
    queryKey: OPS_KEYS.sessions,
    queryFn: async () => {
      const data = await opsFetch<{ sessions: SuperadminSupportSession[] }>("/api/superadmin/support-sessions");
      return data.sessions;
    },
    refetchInterval: 30_000,
  });
}

export function useEnterSupport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (restaurantId: string) =>
      opsFetch<{ id: string; enterUrl: string }>("/api/superadmin/support-sessions", {
        method: "POST",
        body: JSON.stringify({ restaurantId }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: OPS_KEYS.sessions });
      void queryClient.invalidateQueries({ queryKey: ["ops", "account"] });
      void queryClient.invalidateQueries({ queryKey: ["ops", "audit"] });
    },
  });
}

export function useRevokeSupportSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      opsFetch<void>(`/api/superadmin/support-sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: OPS_KEYS.sessions });
      void queryClient.invalidateQueries({ queryKey: ["ops", "account"] });
      void queryClient.invalidateQueries({ queryKey: ["ops", "audit"] });
    },
  });
}

export function useCreateManualPayment(accountId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateManualPaymentInput) =>
      opsFetch<ManualPaymentRecord>(`/api/superadmin/accounts/${encodeURIComponent(accountId)}/manual-payments`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: OPS_KEYS.account(accountId) });
      void queryClient.invalidateQueries({ queryKey: ["ops", "accounts"] });
      void queryClient.invalidateQueries({ queryKey: ["ops", "audit"] });
    },
  });
}

export function useAuditLog(params: { accountId?: string; origin?: AuditOrigin; from?: string; cursor?: string }) {
  const sp = new URLSearchParams();
  if (params.accountId) sp.set("accountId", params.accountId);
  if (params.origin) sp.set("origin", params.origin);
  if (params.from) sp.set("from", params.from);
  if (params.cursor) sp.set("cursor", params.cursor);
  const qs = sp.toString();
  return useQuery({
    queryKey: OPS_KEYS.audit(params),
    queryFn: () => opsFetch<SuperadminAuditList>(`/api/superadmin/audit${qs ? `?${qs}` : ""}`),
  });
}
