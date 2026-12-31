import type { Ref } from "react";
import { LocaleSwitcher } from "@/components/shell/LocaleSwitcher";
import { NotificationBell } from "@/components/shell/NotificationBell";
import { useMyRestaurant } from "@/lib/restaurant";

export const DRAWER_ID = "nav-drawer";

/** Sticky top bar below `lg`: locale card (interactive when multi-local/owner) and the button that opens the drawer. */
export function MobileTopBar({
  open,
  onOpen,
  menuButtonRef,
}: {
  open: boolean;
  onOpen: () => void;
  menuButtonRef: Ref<HTMLButtonElement>;
}) {
  // `RequireRestaurant` guarantees the restaurant is loaded.
  const { data: restaurant } = useMyRestaurant();

  return (
    <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-white px-4 lg:hidden">
      {restaurant && <LocaleSwitcher restaurant={restaurant} variant="topbar" />}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <NotificationBell variant="topbar" />
        <button
          ref={menuButtonRef}
          type="button"
          aria-label="Abrir menú"
          aria-expanded={open}
          aria-controls={DRAWER_ID}
          onClick={onOpen}
          className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-xl hover:bg-bg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <span aria-hidden="true">☰</span>
        </button>
      </div>
    </header>
  );
}
