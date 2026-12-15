import { checkSlug, type PublicMenu, type PublicMenuPaused } from "@menucito/shared";

export const DEFAULT_API_URL = "http://127.0.0.1:8787";

/** How long the API may take before the menu page gives up and answers 503. */
const API_TIMEOUT_MS = 5000;

/** Result of resolving a menu page: the menu, or the reason there is nothing to show. */
export type MenuResult =
  | { status: "ok"; menu: PublicMenu }
  /** The locale exists but a plan downgrade paused it: no menu, only who it is (spec 20c). */
  | { status: "paused"; name: string; logoUrl: string | null }
  | { status: "not-found" }
  | { status: "unavailable" }
  | { status: "redirect"; slug: string };

/**
 * HTTP status and cache policy of a menu page, shared by every page that resolves a menu so the
 * menu and the order detail cannot drift. Errors are real statuses and are never cached. A menu is
 * revalidated on every visit, so pausing or resuming orders shows on the next load (spec 11b,
 * decision 7).
 */
export function responseFor(result: Exclude<MenuResult, { status: "redirect" }>): {
  status: 200 | 404 | 503;
  cacheControl: string;
} {
  if (result.status === "not-found") return { status: 404, cacheControl: "no-store" };
  if (result.status === "unavailable") return { status: 503, cacheControl: "no-store" };
  // Resuming must show on the next visit, so a paused page is never cached either.
  if (result.status === "paused") return { status: 200, cacheControl: "no-store" };
  return { status: 200, cacheControl: "private, no-cache" };
}

/** `apiUrl` without a trailing slash. */
function trimBase(apiUrl: string) {
  return apiUrl.replace(/\/+$/, "");
}

/** Absolute URL of a public media path (`/api/media/...`) served by the API, or `null` when there is none. */
/**
 * The store's WhatsApp number (digits) for the "Pedí por WhatsApp" fallback when the monthly online-orders
 * cap is reached (spec 25). `null` when the API does not publish it.
 */
export function storeWhatsapp(menu: PublicMenu): string | null {
  const value: unknown = menu.restaurant.whatsapp;
  return typeof value === "string" && /\d/.test(value) ? value : null;
}

export function assetUrl(apiUrl: string, path: string | null): string | null {
  return path ? `${trimBase(apiUrl)}${path}` : null;
}

/**
 * Decides what to show for the first path segment `slug`:
 * - a slug that can never exist (invalid or reserved) is "not-found" and never reaches the API;
 * - an uppercase variant of a valid slug is a "redirect" to the lowercase one;
 * - otherwise the API is asked: 200 is "ok" (or "paused" for a paused locale), 404 is "not-found", anything else (5xx, network, timeout) is "unavailable".
 */
export async function resolveMenu(
  slug: string,
  apiUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MenuResult> {
  const lower = slug.toLowerCase();
  if (checkSlug(lower)) return { status: "not-found" };
  if (slug !== lower) return { status: "redirect", slug: lower };

  try {
    const response = await fetchImpl(`${trimBase(apiUrl)}/api/public/menus/${encodeURIComponent(lower)}`, {
      headers: { Accept: "application/json" },
      // The API answers with `max-age=60` for other clients; the page always wants the current menu.
      cache: "no-store",
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (response.status === 404) return { status: "not-found" };
    if (!response.ok) return { status: "unavailable" };
    const body = (await response.json()) as PublicMenu | PublicMenuPaused;
    if ("paused" in body) return { status: "paused", name: body.name, logoUrl: body.logoUrl };
    return { status: "ok", menu: body };
  } catch {
    return { status: "unavailable" };
  }
}
