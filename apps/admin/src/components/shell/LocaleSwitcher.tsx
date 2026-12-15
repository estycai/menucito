import { useEffect, useId, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { LocaleSummary, MyRestaurant } from "@menucito/shared";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import { ProBadge } from "@/components/ProBadge";
import { Badge } from "@/components/ui/badge";
import { activeNavItem, canSeeNavItem, visibleNavItems } from "@/lib/nav";
import { PLAN_SWITCH_ENABLED } from "@/lib/config";
import { addLocaleAction } from "@/lib/plans";
import { publicMenuUrl, resetCacheForLocaleSwitch } from "@/lib/restaurant";
import { cn } from "@/lib/utils";
import { AddLocaleDialog } from "./AddLocaleDialog";

/** Picks the route to land on after switching locales: same section root, or Pedidos, or first allowed section. */
export function targetRouteAfterLocaleSwitch(pathname: string, access: MyRestaurant["access"]): string {
  const current = activeNavItem(pathname);
  if (current && canSeeNavItem(current, access)) return current.to;
  const visible = visibleNavItems(access);
  const orders = visible.find((item) => item.id === "orders");
  return orders?.to ?? visible[0]?.to ?? "/pedidos";
}

/** Marks a locale a plan downgrade paused (read-only until the plan goes back up). */
function PausedChip() {
  return (
    <Badge tone="warning" className="shrink-0">
      Pausado
    </Badge>
  );
}

interface LocaleSwitcherProps {
  restaurant: MyRestaurant;
  variant: "sidebar" | "topbar";
  /** Called after switching locales or opening the create modal (closes the mobile drawer). */
  onSwitch?: () => void;
}

/**
 * Restaurant card that opens the "Tus locales" selector when the user has 2+ locales or is the owner
 * (who can add another locale). Staff with a single locale get a plain, non-interactive card.
 */
export function LocaleSwitcher({ restaurant, variant, onSwitch }: LocaleSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const interactive = restaurant.locales.length >= 2 || restaurant.isOwner;
  const addAction = addLocaleAction(restaurant.account);
  // Extra locales are charged from 21c on; until then only the test-only plan switch allows them.
  const addDisabled = addAction === "contact" || (addAction === "extra" && !PLAN_SWITCH_ENABLED);
  const { used, max } = restaurant.account.localesUsage;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function selectLocale(locale: LocaleSummary) {
    setOpen(false);
    if (locale.id === restaurant.id) return;
    const nextPath = targetRouteAfterLocaleSwitch(pathname, restaurant.access);
    resetCacheForLocaleSwitch(queryClient, locale.id, locale.name);
    navigate(nextPath, { replace: true });
    onSwitch?.();
  }

  function handleCreated() {
    const nextPath = targetRouteAfterLocaleSwitch(pathname, restaurant.access);
    navigate(nextPath, { replace: true });
    onSwitch?.();
  }

  const triggerContent =
    variant === "sidebar" ? (
      <>
        <RestaurantAvatar name={restaurant.name} logoUrl={restaurant.logoUrl} size="sm" />
        <div className="flex min-w-0 flex-1 flex-col text-left">
          <b className="truncate text-sm">{restaurant.name}</b>
          {/* The sidebar card is narrow: the chip takes the link's line so the name keeps its width. */}
          {restaurant.paused ? (
            <span className="pt-0.5">
              <PausedChip />
            </span>
          ) : (
            <span className="truncate text-xs text-muted">{publicMenuUrl(restaurant.slug)}</span>
          )}
        </div>
        {interactive && (
          <span aria-hidden="true" className="shrink-0 text-xs text-muted">
            {open ? "▴" : "▾"}
          </span>
        )}
      </>
    ) : (
      <>
        <RestaurantAvatar name={restaurant.name} logoUrl={restaurant.logoUrl} size="sm" />
        <b className="min-w-0 truncate text-[15px]">{restaurant.name}</b>
        {restaurant.paused && <PausedChip />}
        {interactive && (
          <span aria-hidden="true" className="shrink-0 text-xs text-muted">
            {open ? "▴" : "▾"}
          </span>
        )}
      </>
    );

  if (!interactive) {
    return variant === "sidebar" ? (
      <div className="flex items-center gap-3 rounded-xl bg-addon p-3">{triggerContent}</div>
    ) : (
      <div className="flex min-w-0 flex-1 items-center gap-3">{triggerContent}</div>
    );
  }

  return (
    <div ref={containerRef} className={cn("relative", variant === "topbar" && "min-w-0 flex-1")}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          "flex cursor-pointer items-center gap-3 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
          variant === "sidebar"
            ? "w-full rounded-xl bg-addon p-3 hover:bg-bg"
            : "min-h-11 max-w-full rounded-lg px-1.5 hover:bg-bg",
        )}
      >
        {triggerContent}
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Tus locales"
          className={cn(
            "absolute z-40 mt-2 w-[260px] max-w-[calc(100vw-2rem)] rounded-2xl border border-line bg-white p-2 shadow-xl",
            variant === "sidebar" ? "left-0" : "left-0",
          )}
        >
          <p className="m-0 px-3 py-1.5 text-[11px] font-bold tracking-wide text-muted uppercase">Tus locales</p>
          <ul className="m-0 flex max-h-60 list-none flex-col gap-0.5 overflow-y-auto p-0">
            {restaurant.locales.map((locale) => {
              const active = locale.id === restaurant.id;
              return (
                <li key={locale.id}>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => selectLocale(locale)}
                    className={cn(
                      "flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-primary",
                      active ? "bg-nav-active text-link" : "text-ink hover:bg-bg",
                    )}
                  >
                    <RestaurantAvatar name={locale.name} logoUrl={locale.logoUrl} size="sm" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm font-bold">{locale.name}</span>
                      <span className="truncate text-xs text-muted">{publicMenuUrl(locale.slug)}</span>
                    </span>
                    {locale.paused && <PausedChip />}
                    {active && (
                      <span aria-hidden="true" className="shrink-0 text-sm font-bold text-primary">
                        ✓
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>

          {restaurant.isOwner && (
            <div className="mt-1.5 border-t border-line pt-1.5">
              <button
                type="button"
                role="menuitem"
                disabled={addDisabled}
                onClick={() => {
                  setOpen(false);
                  if (addAction === "upgrade") navigate("/plan");
                  else setAdding(true);
                }}
                className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-xl px-3 text-left text-sm font-bold text-primary hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:text-muted disabled:hover:bg-transparent"
              >
                <span aria-hidden="true">+</span>
                Agregar local
                {addAction === "upgrade" && <ProBadge />}
                {addAction === "extra" && !PLAN_SWITCH_ENABLED && (
                  <span className="text-[11px] font-normal text-muted">Disponible pronto</span>
                )}
              </button>
              <p className="m-0 px-3 pt-1 pb-1 text-[11px] text-muted">
                {addAction === "contact" && "Escribinos para sumar más locales. "}
                Locales: {used} de {max ?? "ilimitados"}
              </p>
            </div>
          )}
        </div>
      )}

      {adding && (
        <AddLocaleDialog extraLocale={addAction === "extra"} onClose={() => setAdding(false)} onCreated={handleCreated} />
      )}
    </div>
  );
}
