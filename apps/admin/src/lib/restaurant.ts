import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import type {
  ApiErrorBody,
  CoverUploadResult,
  CreateLocaleInput,
  CreateRestaurantInput,
  LocaleSummary,
  LogoUploadResult,
  MyRestaurant,
  Restaurant,
  SlugAvailability,
  UpdateAppearanceInput,
} from "@menucito/shared";
import { SESSION_KEY, useSession } from "./session";

/** Public host of the menus. Placeholder until the real domain is bought. */
export const PUBLIC_BASE: string = import.meta.env.VITE_PUBLIC_BASE || "salecomanda.com";

export const publicMenuUrl = (slug: string) => `${PUBLIC_BASE}/${slug}`;
export const RESTAURANT_KEY = ["restaurant", "me"] as const;
export const SLUG_AVAILABILITY_KEY = ["restaurant", "slug-available"] as const;

const SESSION_RESTAURANT_KEY = "menucito:activeRestaurantId";
const LAST_RESTAURANT_KEY = "menucito:lastRestaurantId";

/** In-memory name of the last loaded active locale in this tab (for the access-revoked toast). */
let lastKnownLocale: { id: string; name: string } | null = null;

function safeGet(storage: Storage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeSet(storage: Storage | undefined, key: string, value: string | null) {
  try {
    if (!storage) return;
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {
    // Storage unavailable (private mode or SSR/test): fall back cleanly.
  }
}

/**
 * Active restaurant id for this browser tab. Pinned in `sessionStorage` so two tabs can view two
 * different locales at once; a brand-new tab inherits the last locale used from `localStorage`.
 */
export function getActiveRestaurantId(): string | null {
  if (typeof window === "undefined") return null;
  const tabId = safeGet(window.sessionStorage, SESSION_RESTAURANT_KEY);
  if (tabId) return tabId;
  const lastId = safeGet(window.localStorage, LAST_RESTAURANT_KEY);
  if (lastId) {
    safeSet(window.sessionStorage, SESSION_RESTAURANT_KEY, lastId);
    notifyActiveLocale();
  }
  return lastId;
}

const activeLocaleListeners = new Set<() => void>();

function notifyActiveLocale() {
  for (const listener of activeLocaleListeners) listener();
}

function subscribeActiveLocale(listener: () => void) {
  activeLocaleListeners.add(listener);
  return () => activeLocaleListeners.delete(listener);
}

/** Pure read of this tab's active locale (no fallback write), for `useSyncExternalStore`. */
function readTabRestaurantId(): string | null {
  return typeof window === "undefined" ? null : safeGet(window.sessionStorage, SESSION_RESTAURANT_KEY);
}

/**
 * The tab's active locale id, re-rendering when it changes. `RequireAuth` keys the app tree with it:
 * switching locales remounts every page, so no mounted screen keeps showing the previous locale's data.
 */
export function useActiveRestaurantId(): string | null {
  return useSyncExternalStore(subscribeActiveLocale, readTabRestaurantId, () => null);
}

/** Updates the active restaurant id for this tab and remembers it as the default for new tabs. */
export function setActiveRestaurantId(id: string | null, name?: string) {
  if (typeof window === "undefined") return;
  const changed = readTabRestaurantId() !== id;
  safeSet(window.sessionStorage, SESSION_RESTAURANT_KEY, id);
  if (id) {
    safeSet(window.localStorage, LAST_RESTAURANT_KEY, id);
    if (name) lastKnownLocale = { id, name };
  } else {
    lastKnownLocale = null;
  }
  if (changed) notifyActiveLocale();
}

/** Clears both tab and cross-tab locale state (called on sign-out so the next login starts clean). */
export function clearActiveRestaurantId() {
  if (typeof window === "undefined") return;
  const changed = readTabRestaurantId() !== null;
  safeSet(window.sessionStorage, SESSION_RESTAURANT_KEY, null);
  safeSet(window.localStorage, LAST_RESTAURANT_KEY, null);
  lastKnownLocale = null;
  if (changed) notifyActiveLocale();
}

// Support handoff (`GET /api/support/enter`): pin the requested locale for this tab and strip the query param.
if (typeof window !== "undefined" && window.location?.href) {
  const url = new URL(window.location.href);
  const supportRestaurantId = url.searchParams.get("supportRestaurantId")?.trim();
  if (supportRestaurantId) {
    setActiveRestaurantId(supportRestaurantId);
    url.searchParams.delete("supportRestaurantId");
    window.history?.replaceState({}, "", url.pathname + url.search + url.hash);
  }
}

// A brand-new tab adopts the last locale used before the first render reads it (no remount later).
getActiveRestaurantId();

/** Header object carrying `X-Restaurant-Id` when a locale is active in this tab. */
export function restaurantHeaders(): Record<string, string> {
  const id = getActiveRestaurantId();
  return id ? { "X-Restaurant-Id": id } : {};
}

/** Clears the cached server data for a locale switch while keeping the signed-in session. */
export function resetCacheForLocaleSwitch(queryClient: QueryClient, targetId: string | null, name?: string) {
  const session = queryClient.getQueryData(SESSION_KEY);
  setActiveRestaurantId(targetId, name);
  queryClient.clear();
  if (session !== undefined) queryClient.setQueryData(SESSION_KEY, session);
}

/** Handles a 404 `RESTAURANT_NOT_FOUND` caused by revoked access to the currently active locale. */
export function handleRevokedActiveLocale(queryClient: QueryClient) {
  const lostId = getActiveRestaurantId();
  if (!lostId) return false;
  const lostName = lastKnownLocale?.id === lostId ? lastKnownLocale.name : null;
  clearActiveRestaurantId();
  const session = queryClient.getQueryData(SESSION_KEY);
  queryClient.clear();
  if (session !== undefined) queryClient.setQueryData(SESSION_KEY, session);
  if (lostName) {
    toast.warning(`Ya no tenés acceso a ${lostName}`, { id: "locale-access-lost" });
  }
  return true;
}

/** Error thrown for non-2xx API responses, carrying the `{error: {code}}` code. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly limit?: string,
    /** On 409 `LOCALES_OVER_LIMIT`: the account's locales, to pick which ones stay active. */
    readonly locales?: LocaleSummary[],
    /** On 409 `LOCALES_OVER_LIMIT`: how many locales the new plan keeps active. */
    readonly maxLocales?: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  // JSON for string bodies; FormData gets its multipart Content-Type (with boundary) from the browser.
  const json = typeof init.body === "string" ? { "Content-Type": "application/json" } : undefined;
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { ...restaurantHeaders(), ...json, ...init.headers },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
    throw new ApiError(
      res.status,
      body?.error?.code ?? "UNKNOWN",
      body?.error?.message ?? res.statusText,
      body?.error?.limit,
      body?.error?.locales,
      body?.error?.maxLocales,
    );
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** Query of the logged-in user's active locale, or `null` when they have not created one yet. */
export function myRestaurantOptions(userId: string | undefined) {
  return queryOptions({
    // Keyed by user so a different login in the same tab never sees a cached restaurant.
    queryKey: [...RESTAURANT_KEY, userId],
    enabled: Boolean(userId),
    queryFn: async () => {
      const sentId = getActiveRestaurantId();
      const lostName = sentId && lastKnownLocale?.id === sentId ? lastKnownLocale.name : null;
      try {
        const data = await api<MyRestaurant>("/api/restaurants/me");
        setActiveRestaurantId(data.id, data.name);
        return data;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404 && error.code === "RESTAURANT_NOT_FOUND") {
          if (!sentId) return null;
          // The active locale in this tab was revoked or belongs to another account: retry without header.
          clearActiveRestaurantId();
          try {
            const fallback = await api<MyRestaurant>("/api/restaurants/me");
            setActiveRestaurantId(fallback.id, fallback.name);
            if (lostName) {
              toast.warning(`Ya no tenés acceso a ${lostName}`, { id: "locale-access-lost" });
            }
            return fallback;
          } catch (retryError) {
            if (retryError instanceof ApiError && retryError.status === 404) return null;
            throw retryError;
          }
        }
        throw error;
      }
    },
    staleTime: 60_000,
    // The owner can change this member's role, locales or status at any time: coming back to the tab
    // always asks again, so the navigation follows the current permissions (spec 12 & 20a).
    refetchOnWindowFocus: "always",
  });
}

/** The logged-in user's active locale with access, locales list and account summary, or `null` before onboarding. */
export function useMyRestaurant() {
  const { data: session } = useSession();
  return useQuery(myRestaurantOptions(session?.user.id));
}

/** Query options for the availability of `slug`; also used with `fetchQuery` right before submitting. */
export function slugAvailabilityOptions(slug: string) {
  return queryOptions({
    queryKey: [...SLUG_AVAILABILITY_KEY, slug],
    queryFn: () => api<SlugAvailability>(`/api/restaurants/slug-available?slug=${encodeURIComponent(slug)}`),
    staleTime: 10_000,
  });
}

/** Availability of `slug` (pass an already debounced value). Disabled while `enabled` is false. */
export function useSlugAvailability(slug: string, enabled: boolean) {
  return useQuery({ ...slugAvailabilityOptions(slug), enabled });
}

export function useCreateRestaurant() {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  return useMutation({
    mutationFn: (input: CreateRestaurantInput) =>
      api<Restaurant>("/api/restaurants", { method: "POST", body: JSON.stringify(input) }),
    // `POST /api/restaurants` answers a plain restaurant: read `/me` so the cache has `access` and `locales` too.
    onSuccess: (created) => {
      setActiveRestaurantId(created.id, created.name);
      return queryClient.fetchQuery({ ...myRestaurantOptions(session?.user.id), staleTime: 0 });
    },
  });
}

/** Creates an additional locale in the owner's account and switches this tab to it. */
export function useCreateLocale() {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  return useMutation({
    mutationFn: (input: CreateLocaleInput) =>
      api<Restaurant>("/api/restaurants", { method: "POST", body: JSON.stringify(input) }),
    onSuccess: async (created) => {
      resetCacheForLocaleSwitch(queryClient, created.id, created.name);
      await queryClient.fetchQuery({ ...myRestaurantOptions(session?.user.id), staleTime: 0 });
    },
  });
}

/** Invalidates the restaurant query so every screen shows the current logo. */
function useInvalidateRestaurant() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: RESTAURANT_KEY });
}

/** Uploads an already normalized WebP logo (see `normalizeLogo`). */
export function useUploadLogo() {
  const invalidate = useInvalidateRestaurant();
  return useMutation({
    mutationFn: (webp: Blob) => {
      const form = new FormData();
      form.append("file", webp, "logo.webp");
      return api<LogoUploadResult>("/api/restaurants/me/logo", { method: "PUT", body: form });
    },
    onSuccess: invalidate,
  });
}

export function useRemoveLogo() {
  const invalidate = useInvalidateRestaurant();
  return useMutation({
    mutationFn: () => api<void>("/api/restaurants/me/logo", { method: "DELETE" }),
    onSuccess: invalidate,
  });
}

/** Uploads an already normalized WebP cover (see `normalizeCover`). */
export function useUploadCover() {
  const invalidate = useInvalidateRestaurant();
  return useMutation({
    mutationFn: (webp: Blob) => {
      const form = new FormData();
      form.append("file", webp, "cover.webp");
      return api<CoverUploadResult>("/api/restaurants/me/cover", { method: "PUT", body: form });
    },
    onSuccess: invalidate,
  });
}

export function useRemoveCover() {
  const invalidate = useInvalidateRestaurant();
  return useMutation({
    mutationFn: () => api<void>("/api/restaurants/me/cover", { method: "DELETE" }),
    onSuccess: invalidate,
  });
}

/** Saves description and/or colors (only the changed keys). Colors are Pro: the API answers 403 `PLAN_FEATURE` otherwise. */
export function useUpdateAppearance() {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  return useMutation({
    mutationFn: (input: UpdateAppearanceInput) =>
      api<Restaurant>("/api/restaurants/me/appearance", { method: "PATCH", body: JSON.stringify(input) }),
    // The answer is a plain restaurant: merge it so the cached `access` and `locales` are kept.
    onSuccess: (restaurant) => {
      queryClient.setQueryData<MyRestaurant | null>([...RESTAURANT_KEY, session?.user.id], (previous) =>
        previous ? { ...previous, ...restaurant } : previous,
      );
    },
  });
}
