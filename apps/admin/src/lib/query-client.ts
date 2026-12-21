import { MutationCache, QueryCache, QueryClient, type QueryKey } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, RESTAURANT_KEY, handleRevokedActiveLocale } from "./restaurant";
import { clearSession } from "./session";

const isRestaurantKey = (key: QueryKey | undefined): boolean =>
  key !== undefined && RESTAURANT_KEY.every((part, index) => key[index] === part);

/** A 401 from our API: the session expired or was revoked. */
export function isUnauthorizedError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

/** 403 codes that mean "what you can do changed": permissions, role, status or locales. */
const ACCESS_ERROR_CODES = new Set(["FORBIDDEN", "MEMBER_INACTIVE", "OWNER_ONLY", "NO_LOCALES"]);

/** A 403 about permissions or locales (not a plan limit): the cached `access` may be out of date. */
export function isAccessError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 403 && ACCESS_ERROR_CODES.has(err.code);
}

/** A 404 `RESTAURANT_NOT_FOUND` on a regular request means the tab's active locale was revoked. */
export function isRevokedLocaleError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404 && err.code === "RESTAURANT_NOT_FOUND";
}

/** A 403 `LOCAL_PAUSED`: the active locale is read-only because a plan downgrade paused it (spec 20c). */
export function isLocalPausedError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 403 && err.code === "LOCAL_PAUSED";
}

/**
 * App query client. Any query or mutation answered with a 401 clears the cached session, so
 * `RequireAuth` sends the user to /login instead of leaving screens stuck on an error. A 403 about
 * permissions refreshes `restaurants/me`, and a 404 `RESTAURANT_NOT_FOUND` with an active locale
 * falls back to the member's first available locale with a notice (spec 20a).
 */
export function createQueryClient(): QueryClient {
  const onError = (err: unknown, failedKey?: QueryKey) => {
    if (isUnauthorizedError(err)) {
      const cached = queryClient.getQueryData<{ support?: unknown }>(RESTAURANT_KEY);
      const wasSupport = Boolean(cached?.support);
      clearSession(queryClient);
      if (wasSupport && typeof window !== "undefined") {
        window.location.replace("/login?supportExpired=1");
      }
    }
    // `restaurants/me` itself answering 403 (`NO_LOCALES`) must not invalidate itself: its observer
    // would refetch right away and loop forever. Its own error already drives the screen.
    else if (isAccessError(err)) {
      if (!isRestaurantKey(failedKey)) void queryClient.invalidateQueries({ queryKey: RESTAURANT_KEY });
    } else if (isLocalPausedError(err)) {
      // Screens show their own generic "no pudimos guardar" message; this says why, once, and refreshes
      // `restaurants/me` so the paused banner shows even when another tab paused the locale.
      toast.error((err as ApiError).message, { id: "local-paused" });
      void queryClient.invalidateQueries({ queryKey: RESTAURANT_KEY });
    } else if (isRevokedLocaleError(err)) {
      if (handleRevokedActiveLocale(queryClient)) void queryClient.invalidateQueries({ queryKey: RESTAURANT_KEY });
    }
  };
  const queryClient: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: (err, query) => onError(err, query.queryKey) }),
    mutationCache: new MutationCache({ onError: (err) => onError(err) }),
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return queryClient;
}
