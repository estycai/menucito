import type { PlanId } from "@menucito/shared";

/** Black pill with the plan that unlocks a feature ("PRO" by default, "COMÚN" for Común features). */
export function ProBadge({ plan = "pro" }: { plan?: PlanId }) {
  return (
    <span className="rounded-full bg-ink px-2 py-[3px] text-[11px] font-bold text-white">
      {plan === "basic" ? "COMÚN" : "PRO"}
    </span>
  );
}
