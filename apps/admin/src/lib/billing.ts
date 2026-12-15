import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BillingCheckoutInput, BillingCheckoutResponse, BillingSummary } from "@menucito/shared";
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
