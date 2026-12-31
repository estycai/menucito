import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EditOrderItemsRequest, OrderDetail, OrderEditPreview } from "@menucito/shared";
import { CASH_KEY } from "./cash";
import { ORDERS_KEY, ORDER_DETAIL_KEY } from "./orders";
import { api } from "./restaurant";

/** `POST /api/orders/:id/items/preview`: totals and cash moves of the edit, computed by the API. */
export function useOrderEditPreview(orderId: string, body: EditOrderItemsRequest | null) {
  return useQuery({
    queryKey: ["orders", "edit-preview", orderId, body],
    queryFn: () =>
      api<OrderEditPreview>(`/api/orders/${orderId}/items/preview`, { method: "POST", body: JSON.stringify(body) }),
    enabled: body !== null,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 0,
  });
}

/** `PUT /api/orders/:id/items`: saves the edit; the board, the detail and the cash change with it. */
export function useEditOrderItems(orderId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: EditOrderItemsRequest) =>
      api<OrderDetail>(`/api/orders/${orderId}/items`, { method: "PUT", body: JSON.stringify(body) }),
    onSuccess: (updated) => {
      queryClient.setQueryData<OrderDetail>(ORDER_DETAIL_KEY(orderId), (previous) => ({
        ...updated,
        whatsappOptIn: updated.whatsappOptIn ?? previous?.whatsappOptIn,
        whatsappWindowOpen: updated.whatsappWindowOpen ?? previous?.whatsappWindowOpen,
        whatsappOptOut: updated.whatsappOptOut ?? previous?.whatsappOptOut,
      }));
      void queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
      void queryClient.invalidateQueries({ queryKey: CASH_KEY });
    },
  });
}
