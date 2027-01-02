import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { formatLocalDateTime, notificationText } from "@menucito/shared";
import { SkeletonList } from "@/components/ui/skeleton";
import { useAccess } from "@/lib/access";
import {
  canSeeBell,
  notificationTarget,
  unreadBadge,
  useMarkNotificationsRead,
  useNotifications,
} from "@/lib/notifications";
import { planHas } from "@/lib/plans";
import { useMyRestaurant } from "@/lib/restaurant";
import { cn } from "@/lib/utils";

/**
 * Bell with the WhatsApp problems of the active locale (spec 29a). The number is what this user has not seen;
 * opening the panel clears it. Solved ones stay listed, marked "Resuelto". In the top bar the panel hangs from
 * the bar itself (its positioned parent), so it fits on a phone.
 */
export function NotificationBell({ variant }: { variant: "sidebar" | "topbar" }) {
  const access = useAccess();
  const { data: restaurant } = useMyRestaurant();
  const visible = canSeeBell(access) && planHas(restaurant?.account.plan ?? "", "customers");
  const { data, isError, isLoading } = useNotifications(visible);
  const markRead = useMarkNotificationsRead();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!visible) return null;
  const unread = data?.unread ?? 0;
  const badge = unreadBadge(unread);
  const notifications = data?.notifications ?? [];

  function toggle() {
    if (!open && unread > 0) markRead.mutate();
    setOpen(!open);
  }

  return (
    <div ref={containerRef} className={cn("shrink-0", variant === "sidebar" && "relative")}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={unread > 0 ? `Notificaciones, ${unread} sin leer` : "Notificaciones"}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={toggle}
        className="relative inline-flex size-11 cursor-pointer items-center justify-center rounded-md text-ink hover:bg-bg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <svg
          aria-hidden="true"
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9Z" />
          <path d="M10 20a2.2 2.2 0 0 0 4 0" />
        </svg>
        {badge && (
          <span
            aria-hidden="true"
            className="absolute top-1 right-1 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-danger px-1 text-[11px] font-extrabold text-white"
          >
            {badge}
          </span>
        )}
      </button>

      {open && (
        <section
          id={panelId}
          aria-label="Notificaciones"
          className={cn(
            "absolute z-40 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-line bg-white p-2 shadow-xl",
            variant === "sidebar" ? "left-0" : "top-full right-4",
          )}
        >
          <h2 className="m-0 px-3 py-1.5 text-sm font-extrabold">Notificaciones</h2>
          {isLoading ? (
            <SkeletonList label="Cargando las notificaciones" rows={3} className="p-1" />
          ) : notifications.length === 0 ? (
            <p className="m-0 px-3 py-4 text-sm text-muted">
              {isError ? "No pudimos cargar las notificaciones." : "No hay nada para revisar."}
            </p>
          ) : (
            <ul className="m-0 flex max-h-[min(60vh,24rem)] list-none flex-col gap-0.5 overflow-y-auto p-0">
              {notifications.map((notification) => {
                const { to, state } = notificationTarget(notification);
                const solved = notification.resolvedAt !== null;
                return (
                  <li key={notification.id}>
                    <Link
                      to={to}
                      state={state}
                      onClick={() => setOpen(false)}
                      className="flex min-h-11 flex-col justify-center rounded-xl px-3 py-2 no-underline hover:bg-bg focus-visible:outline-2 focus-visible:outline-primary"
                    >
                      <span className={cn("text-sm", solved ? "text-muted" : "font-bold text-ink")}>
                        {notificationText(notification)}
                      </span>
                      <span className="text-xs text-muted">
                        {formatLocalDateTime(notification.createdAt)}
                        {solved && " · Resuelto"}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
