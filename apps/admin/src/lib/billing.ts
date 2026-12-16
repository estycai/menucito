import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BillingChangeQuote,
  BillingChangeResult,
  BillingCheckoutInput,
  BillingCheckoutResponse,
  BillingSummary,
  PaidPlanId,
} from "@menucito/shared";
import { CATALOG_KEY } from "./catalog";
import { RESTAURANT_KEY, api } from "./restaurant";

export const BILLING_KEY = ["billing"] as const;

/**
 * Subscription and charges of the account (owner only). While a checkout is being confirmed
 * (`pending` after coming back from Mercado Pago) it polls, so the new plan shows up on its own.
 */
export function useBilling(options: { awaitingPayment?: boolean } = {}) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: BILLING_KEY,
    queryFn: async () => {
      const summary = await api<BillingSummary>("/api/billing");
      // The plan may have changed with a charge: keep the sidebar and the locks in step.
      await queryClient.invalidateQueries({ queryKey: RESTAURANT_KEY });
      return summary;
    },
    refetchInterval: (query) =>
      options.awaitingPayment && query.state.data?.subscription?.paidUntil == null && query.state.dataUpdateCount < 24 ? 5000 : false,
  });
}

/** Creates the Mercado Pago subscription and sends the owner to its checkout. */
export function useCheckout() {
  return useMutation({
    mutationFn: (input: BillingCheckoutInput) =>
      api<BillingCheckoutResponse>("/api/billing/checkout", { method: "POST", body: JSON.stringify(input) }),
    onSuccess: ({ initPoint }) => {
      window.location.assign(initPoint);
    },
  });
}

/** Cancels the renewal; the plan holds until the paid period ends. */
export function useCancelSubscription() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<BillingSummary>("/api/billing/cancel", { method: "POST", body: "{}" }),
    onSuccess: async (summary) => {
      queryClient.setQueryData(BILLING_KEY, summary);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: RESTAURANT_KEY }),
        queryClient.invalidateQueries({ queryKey: CATALOG_KEY }),
      ]);
    },
  });
}

async function refreshAfterPlanChange(queryClient: ReturnType<typeof useQueryClient>, summary?: BillingSummary) {
  if (summary) queryClient.setQueryData(BILLING_KEY, summary);
  else await queryClient.invalidateQueries({ queryKey: BILLING_KEY });
  await Promise.all([queryClient.invalidateQueries({ queryKey: RESTAURANT_KEY }), queryClient.invalidateQueries({ queryKey: CATALOG_KEY })]);
}

/** What changing to `plan` costs today and from the next charge (change 26). */
export function useChangeQuote(plan: PaidPlanId | null) {
  return useQuery({
    queryKey: ["billing", "change", plan],
    queryFn: () => api<BillingChangeQuote>(`/api/billing/change?plan=${plan}`),
    enabled: plan !== null,
    staleTime: 0,
    gcTime: 0,
  });
}

/** Upgrade (goes to Mercado Pago for the difference, or applies at once) or scheduled downgrade. */
export function useChangePlanBilling() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (plan: PaidPlanId) => api<BillingChangeResult>("/api/billing/change", { method: "POST", body: JSON.stringify({ plan }) }),
    onSuccess: async (result) => {
      if (result.kind === "payment") {
        window.location.assign(result.initPoint);
        return;
      }
      await refreshAfterPlanChange(queryClient);
    },
  });
}

/** Asks the API to look for the difference payment ("Ya pagué", or back from Mercado Pago). */
export function useConfirmChange() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<BillingSummary>("/api/billing/change/confirm", { method: "POST", body: "{}" }),
    onSuccess: (summary) => refreshAfterPlanChange(queryClient, summary),
  });
}

/** Drops the pending difference payment. */
export function useCancelChange() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<BillingSummary>("/api/billing/change/cancel", { method: "POST", body: "{}" }),
    onSuccess: (summary) => refreshAfterPlanChange(queryClient, summary),
  });
}

/** Undoes a scheduled downgrade ("Seguir en Pro"). */
export function useKeepPlan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<BillingSummary>("/api/billing/change/keep", { method: "POST", body: "{}" }),
    onSuccess: (summary) => refreshAfterPlanChange(queryClient, summary),
  });
}
