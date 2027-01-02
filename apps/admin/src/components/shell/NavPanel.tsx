import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { BrandLogo } from "@/components/BrandLogo";
import { ProBadge } from "@/components/ProBadge";
import { NO_SECTIONS_MESSAGE } from "@/components/NoAccess";
import { LocaleSwitcher } from "@/components/shell/LocaleSwitcher";
import { PlanExpiryBadge } from "@/components/shell/PlanExpiryBadge";
import { Spinner } from "@/components/ui/spinner";
import { activeNavItem, navPlanLock, visibleNavItems } from "@/lib/nav";
import { planName } from "@/lib/plans";
import { useMyRestaurant } from "@/lib/restaurant";
import { useSession, useSignOut } from "@/lib/session";
import { cn } from "@/lib/utils";

const itemClass =
  "flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-md px-3 text-left text-[15px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

/**
 * Panel navigation: wordmark, locale switcher card, sections, account summary and "Cerrar sesión".
 * Rendered once in the desktop sidebar and once in the mobile drawer.
 */
export function NavPanel({
  onNavigate,
  headerAction,
}: {
  /** Called when a section link is clicked (the drawer closes on it). */
  onNavigate?: () => void;
  /** Extra control next to the wordmark: the bell in the sidebar, the close button in the drawer. */
  headerAction?: ReactNode;
}) {
  const { pathname } = useLocation();
  // `RequireRestaurant` guarantees the restaurant is loaded.
  const { data: restaurant } = useMyRestaurant();
  const { data: session } = useSession();
  const signOut = useSignOut();
  const active = activeNavItem(pathname);
  const isSupport = Boolean(restaurant?.support);
  // Only the sections the member may open (spec 12, scenario 39; spec 27 support mode).
  const items = visibleNavItems(restaurant?.access, { isSupport });
  const userName = session?.user.name?.trim() || session?.user.email || "";

  return (
    <nav aria-label="Panel" className="flex h-full min-h-0 flex-col gap-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <BrandLogo className="h-7 text-primary" />
        {headerAction}
      </div>

      {restaurant && <LocaleSwitcher restaurant={restaurant} variant="sidebar" onSwitch={onNavigate} />}

      <ul className="m-0 flex min-h-0 flex-1 list-none flex-col gap-1 overflow-y-auto p-0">
        {items.length === 0 && (
          <li className="px-3 py-2 text-sm text-muted">{NO_SECTIONS_MESSAGE}</li>
        )}
        {items.map((item) => {
          const current = item.id === active?.id;
          const lock = restaurant ? navPlanLock(item, restaurant.account.plan) : null;
          return (
            <li key={item.id}>
              <Link
                to={item.to}
                aria-current={current ? "page" : undefined}
                onClick={onNavigate}
                className={cn(itemClass, current ? "bg-nav-active font-bold text-link" : "text-ink hover:bg-bg")}
              >
                {item.label}
                {item.isNew && (
                  <span className="rounded-full bg-primary-soft px-1.5 py-0.5 text-[10px] font-extrabold tracking-wide text-primary">
                    NUEVO
                  </span>
                )}
                {isSupport && item.supportReadOnly && (
                  <span className="ml-auto rounded-full bg-tab px-1.5 py-0.5 text-[10px] font-semibold text-muted">
                    Solo ver
                  </span>
                )}
                {lock && <ProBadge plan={lock} />}
              </Link>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-col gap-1 border-t border-line pt-3">
        {restaurant && (
          <div className="flex flex-col px-3 pb-1">
            {userName && <span className="truncate text-sm font-bold text-ink">{userName}</span>}
            <span className="flex items-center truncate text-xs text-muted">
              <span className="truncate">
                {isSupport ? "Modo soporte" : restaurant.access.role.name} · Plan {planName(restaurant.account.plan)}
              </span>
              {restaurant.planExpiry && (
                <PlanExpiryBadge plan={restaurant.account.plan} paidUntil={restaurant.planExpiry.paidUntil} />
              )}
            </span>
          </div>
        )}
        <button
          type="button"
          disabled={signOut.isPending}
          onClick={() => signOut.mutate()}
          className={cn(itemClass, "text-muted hover:bg-bg disabled:pointer-events-none disabled:opacity-60")}
        >
          {signOut.isPending && <Spinner />}
          Cerrar sesión
        </button>
      </div>
    </nav>
  );
}
