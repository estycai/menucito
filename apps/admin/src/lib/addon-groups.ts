import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AddonGroup, AddonGroupRequest, ReorderAddonGroupsInput } from "@menucito/shared";
import { CATALOG_KEY } from "./catalog";
import { api, useActiveRestaurantId } from "./restaurant";
import { useSession } from "./session";

export const ADDON_GROUPS_KEY = ["addon-groups"] as const;

export function useAddonGroups(enabled = true) {
  const { data: session } = useSession();
  const restaurantId = useActiveRestaurantId();
  return useQuery({
    queryKey: [...ADDON_GROUPS_KEY, session?.user.id, restaurantId],
    enabled: Boolean(session?.user.id) && enabled,
    queryFn: async () => (await api<{ groups: AddonGroup[] }>("/api/addon-groups")).groups,
  });
}

function useAddonGroupsMutation<TVariables, TResult>(mutationFn: (variables: TVariables) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ADDON_GROUPS_KEY });
      void queryClient.invalidateQueries({ queryKey: CATALOG_KEY });
    },
  });
}

const jsonBody = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export function useCreateAddonGroup() {
  return useAddonGroupsMutation((input: AddonGroupRequest) =>
    api<AddonGroup>("/api/addon-groups", jsonBody("POST", input)),
  );
}

export function useUpdateAddonGroup() {
  return useAddonGroupsMutation(({ id, ...input }: AddonGroupRequest & { id: string }) =>
    api<AddonGroup>(`/api/addon-groups/${id}`, jsonBody("PUT", input)),
  );
}

export function useDuplicateAddonGroup() {
  return useAddonGroupsMutation((id: string) =>
    api<AddonGroup>(`/api/addon-groups/${id}/duplicate`, { method: "POST" }),
  );
}

export function useToggleAddonGroupVisible() {
  return useAddonGroupsMutation(({ id, visible }: { id: string; visible: boolean }) =>
    api<AddonGroup>(`/api/addon-groups/${id}/visible`, jsonBody("PATCH", { visible })),
  );
}

export function useReorderAddonGroups() {
  return useAddonGroupsMutation((input: ReorderAddonGroupsInput) =>
    api<void>("/api/addon-groups/order", jsonBody("PUT", input)),
  );
}

export function useDeleteAddonGroup() {
  return useAddonGroupsMutation((id: string) => api<void>(`/api/addon-groups/${id}`, { method: "DELETE" }));
}

export function formatAddonGroupSummary(group: Pick<AddonGroup, "addons" | "maxQty">): string {
  const count = group.addons.length;
  const label = count === 1 ? "1 adicional" : `${count} adicionales`;
  return `${label} - Máx. ${group.maxQty}`;
}
