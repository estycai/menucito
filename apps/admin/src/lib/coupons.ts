import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  normalizeMenuName,
  type CouponCustomerOption,
  type CouponDetail,
  type CouponListQuery,
  type CouponListResponse,
  type CouponMessageResponse,
  type CouponOptionLocale,
  type CouponOptionsResponse,
  type CouponOrdersResponse,
  type CouponValidationResponse,
  type CreateCouponRequest,
  type OfferCouponResponse,
  type SpecialCouponsRequest,
  type UpdateCouponRequest,
  type ValidateCouponRequestInput,
} from "@menucito/shared";
import { CUSTOMERS_KEY } from "./customers";
import { api, publicMenuUrl } from "./restaurant";

export const COUPONS_KEY = ["coupons"] as const;
export const COUPON_DETAIL_KEY = (id: string) => [...COUPONS_KEY, "detail", id] as const;
export const COUPON_ORDERS_KEY = (id: string, page: number) => [...COUPONS_KEY, "orders", id, page] as const;
export const COUPON_OPTIONS_KEY = [...COUPONS_KEY, "options"] as const;
export const COUPON_MESSAGE_KEY = [...COUPONS_KEY, "message"] as const;

export function couponMenuLink(slug: string, code: string): string {
  return `https://${publicMenuUrl(slug)}?cupon=${encodeURIComponent(code)}`;
}

export function useCoupons(query: Partial<CouponListQuery>) {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.status) params.set("status", query.status);
  if (query.restaurantId) params.set("restaurantId", query.restaurantId);
  if (query.sort) params.set("sort", query.sort);
  if (query.page && query.page > 1) params.set("page", String(query.page));
  const qs = params.toString();

  return useQuery({
    queryKey: [...COUPONS_KEY, "list", query],
    queryFn: () => api<CouponListResponse>(`/api/coupons${qs ? `?${qs}` : ""}`),
    placeholderData: keepPreviousData,
  });
}

export function useCouponDetail(id: string | undefined) {
  return useQuery({
    queryKey: COUPON_DETAIL_KEY(id ?? ""),
    queryFn: () => api<CouponDetail>(`/api/coupons/${encodeURIComponent(id!)}`),
    enabled: Boolean(id),
  });
}

export function useCouponOrders(id: string | undefined, page: number) {
  return useQuery({
    queryKey: COUPON_ORDERS_KEY(id ?? "", page),
    queryFn: () => api<CouponOrdersResponse>(`/api/coupons/${encodeURIComponent(id!)}/orders?page=${page}`),
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
  });
}

export function useCouponOptions(enabled = true) {
  return useQuery({
    queryKey: COUPON_OPTIONS_KEY,
    queryFn: () => api<CouponOptionsResponse>("/api/coupons/options"),
    enabled,
  });
}

export function useCouponCustomers(q: string, restaurantIds: readonly string[], enabled: boolean) {
  const params = new URLSearchParams();
  if (q.trim()) params.set("q", q.trim());
  if (restaurantIds.length > 0) params.set("restaurantIds", restaurantIds.join(","));
  const qs = params.toString();

  return useQuery({
    queryKey: [...COUPONS_KEY, "customers", q.trim(), restaurantIds],
    queryFn: () => api<CouponCustomerOption[]>(`/api/coupons/customers${qs ? `?${qs}` : ""}`),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export function useCreateCoupon() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateCouponRequest) =>
      api<CouponDetail>("/api/coupons", { method: "POST", body: JSON.stringify(body) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: COUPONS_KEY });
    },
  });
}

export function useUpdateCoupon(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateCouponRequest) =>
      api<CouponDetail>(`/api/coupons/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }),
    onSuccess: (updated) => {
      queryClient.setQueryData(COUPON_DETAIL_KEY(id), updated);
      void queryClient.invalidateQueries({ queryKey: COUPONS_KEY });
    },
  });
}

export function useDeleteCoupon() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/api/coupons/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: COUPONS_KEY });
    },
  });
}

export function validateManualOrderCoupon(body: ValidateCouponRequestInput): Promise<CouponValidationResponse> {
  return api<CouponValidationResponse>("/api/orders/coupon", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function useOfferCoupon() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ couponId, customerIds }: { couponId: string; customerIds: string[] }) =>
      api<OfferCouponResponse>(`/api/coupons/${encodeURIComponent(couponId)}/links`, {
        method: "POST",
        body: JSON.stringify({ customerIds }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: COUPONS_KEY });
      void queryClient.invalidateQueries({ queryKey: CUSTOMERS_KEY });
    },
  });
}

export function useCreateSpecialCoupons() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SpecialCouponsRequest) =>
      api<OfferCouponResponse>("/api/coupons/special", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: COUPONS_KEY });
      void queryClient.invalidateQueries({ queryKey: CUSTOMERS_KEY });
    },
  });
}

export function useMarkCouponOpened() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ couponId, customerId }: { couponId: string; customerId: string }) =>
      api<{ whatsappOpenedAt: number }>(`/api/coupons/${encodeURIComponent(couponId)}/links/opened`, {
        method: "POST",
        body: JSON.stringify({ customerId }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: COUPONS_KEY });
      void queryClient.invalidateQueries({ queryKey: CUSTOMERS_KEY });
    },
  });
}

export function useCouponMessage(enabled = true) {
  return useQuery({
    queryKey: COUPON_MESSAGE_KEY,
    queryFn: () => api<CouponMessageResponse>("/api/coupons/message"),
    enabled,
  });
}

export function useUpdateCouponMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (message: string | null) =>
      api<CouponMessageResponse>("/api/coupons/message", {
        method: "PUT",
        body: JSON.stringify({ message }),
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(COUPON_MESSAGE_KEY, saved);
    },
  });
}

export function usePatchCoupon() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateCouponRequest }) =>
      api<CouponDetail>(`/api/coupons/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }),
    onSuccess: (updated) => {
      queryClient.setQueryData(COUPON_DETAIL_KEY(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: COUPONS_KEY });
    },
  });
}

/** `YYYY-MM-DD` as `DD/MM/YYYY`. */
export function formatDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split("-");
  return `${d}/${m}/${y}`;
}

/** Validity of a coupon in words ("Del 01/12/2026 al 31/12/2026"). */
export function formatCouponDates(startsAt: string | null, endsAt: string | null): string {
  if (startsAt && endsAt) return `Del ${formatDateKey(startsAt)} al ${formatDateKey(endsAt)}`;
  if (startsAt) return `Desde el ${formatDateKey(startsAt)}`;
  if (endsAt) return `Hasta el ${formatDateKey(endsAt)}`;
  return "Sin vencimiento";
}

export interface CrossLocaleProductMatch {
  restaurantId: string;
  restaurantName: string;
  productId: string;
  productName: string;
}

/**
 * Finds products with the same normalized name in the same normalized category across other covered locales
 * (spec 28a: explicit per-locale selection, name matching is only for suggestions).
 */
export function findCrossLocaleProductMatches(
  locales: readonly CouponOptionLocale[],
  sourceLocaleId: string,
  productName: string,
  categoryName: string,
  coveredLocaleIds: ReadonlySet<string>,
  alreadySelectedProductIds: ReadonlySet<string>,
): CrossLocaleProductMatch[] {
  const normProd = normalizeMenuName(productName);
  const normCat = normalizeMenuName(categoryName);
  const matches: CrossLocaleProductMatch[] = [];

  for (const loc of locales) {
    if (loc.id === sourceLocaleId || !coveredLocaleIds.has(loc.id)) continue;
    for (const cat of loc.categories) {
      if (normalizeMenuName(cat.name) !== normCat) continue;
      for (const prod of cat.products) {
        if (normalizeMenuName(prod.name) === normProd && !alreadySelectedProductIds.has(prod.id)) {
          matches.push({
            restaurantId: loc.id,
            restaurantName: loc.name,
            productId: prod.id,
            productName: prod.name,
          });
        }
      }
    }
  }
  return matches;
}
