import { useId, useRef, useState } from "react";
import { formatDayMonthAr, planName } from "@menucito/shared";

const TOOLTIP_WIDTH = 256;

/**
 * Yellow "!" badge shown next to the plan name in the sidebar from 7 days before a manual plan
 * expires (spec 27). Hover, focus, or tap reveals the renewal tooltip without opening any modal.
 * The tooltip is `position: fixed` because the sidebar footer truncates (overflow hidden) its text.
 */
export function PlanExpiryBadge({ plan, paidUntil }: { plan: string; paidUntil: string }) {
  const [anchor, setAnchor] = useState<{ left: number; bottom: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tooltipId = useId();
  const ddmm = formatDayMonthAr(paidUntil);
  const name = planName(plan);

  const open = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.max(8, Math.min(rect.left - 8, window.innerWidth - TOOLTIP_WIDTH - 8));
    setAnchor({ left, bottom: window.innerHeight - rect.top + 8 });
  };
  const close = () => setAnchor(null);

  return (
    <span className="inline-flex items-center" onMouseEnter={open} onMouseLeave={close}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={`Aviso de vencimiento del plan ${name}`}
        aria-describedby={anchor ? tooltipId : undefined}
        aria-expanded={anchor !== null}
        onFocus={open}
        onBlur={close}
        // Opening only: focus already fires before the click, so a toggle here closed it on every tap.
        onClick={open}
        onKeyDown={(event) => {
          if (event.key === "Escape") close();
        }}
        className="ml-1.5 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-full bg-[#F4DE6E] text-[11px] font-black leading-none text-[#121528] ring-1 ring-[#121528]/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        !
      </button>
      {anchor && (
        <span
          id={tooltipId}
          role="tooltip"
          style={{ left: anchor.left, bottom: anchor.bottom, width: TOOLTIP_WIDTH }}
          className="fixed z-50 rounded-xl border border-line bg-[#121528] p-3 text-xs leading-relaxed font-normal whitespace-normal text-white shadow-lg"
        >
          Tu plan {name} vence el {ddmm}. Escribinos para renovarlo. Si no, el {ddmm} pasás a Gratis y no perdés nada de
          lo cargado.
        </span>
      )}
    </span>
  );
}
