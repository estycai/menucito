import { useEffect, useId, useRef, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export interface ActionsMenuItem {
  label: string;
  onSelect: () => void;
  /** Opens this link in a new tab; a real link, so no browser blocks it. */
  href?: string;
  danger?: boolean;
}

/**
 * "…" button that opens a small menu of actions. Keyboard: Enter or the arrows open it, the arrows
 * move, Escape closes it and gives the focus back to the button; a click outside closes it too.
 */
export function ActionsMenu({
  label,
  items,
  busy = false,
}: {
  label: string;
  items: readonly ActionsMenuItem[];
  /** An action of the menu is in progress: the button turns and does not open. */
  busy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    rootRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }

  function onMenuKeyDown(event: React.KeyboardEvent) {
    const entries = [...(rootRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const index = entries.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      entries[(index + 1) % entries.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      entries[(index - 1 + entries.length) % entries.length]?.focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        disabled={busy}
        aria-busy={busy || undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className="inline-flex size-11 cursor-pointer items-center justify-center rounded-lg text-ink hover:bg-bg focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-progress disabled:opacity-60"
      >
        {busy ? (
          <Spinner className="mr-0 size-5" />
        ) : (
          <svg viewBox="0 0 24 24" aria-hidden="true" className="size-5" fill="currentColor">
            <circle cx="12" cy="5" r="1.8" />
            <circle cx="12" cy="12" r="1.8" />
            <circle cx="12" cy="19" r="1.8" />
          </svg>
        )}
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className="absolute top-full right-0 z-20 mt-1 flex min-w-[200px] flex-col rounded-xl border border-line bg-white p-1 shadow-lg"
        >
          {items.map((item) => {
            const shared = {
              role: "menuitem",
              onClick: () => {
                close(false);
                item.onSelect();
              },
              className: cn(
                "flex min-h-11 w-full cursor-pointer items-center rounded-lg px-3 text-left text-sm font-bold no-underline hover:bg-bg focus-visible:bg-bg focus-visible:outline-2 focus-visible:outline-primary",
                item.danger ? "text-danger" : "text-ink",
              ),
            };
            return item.href ? (
              <a key={item.label} href={item.href} target="_blank" rel="noopener noreferrer" {...shared}>
                {item.label}
              </a>
            ) : (
              <button key={item.label} type="button" {...shared}>
                {item.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
