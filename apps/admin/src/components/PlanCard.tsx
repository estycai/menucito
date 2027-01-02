import type { ReactNode } from "react";
import {
  EXTRA_LOCAL_PRICE,
  PLAN_LIMITS,
  formatArs,
  planAnnualSavingsCents,
  planChargeCents,
  planMonthlyEquivalentCents,
  type BillingCycle,
  type PlanId,
} from "@menucito/shared";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { planFeatures, planName, planTagline } from "@/lib/plans";
import { cn } from "@/lib/utils";

interface PlanCardProps {
  plan: PlanId;
  cycle: BillingCycle;
  isCurrent: boolean;
  /**
   * Starts the purchase of `plan` for `cycle`. Mercado Pago plugs in here: while it is missing the
   * button of a paid plan is disabled and says the payment is coming soon.
   */
  onSubscribe?: (plan: PlanId, cycle: BillingCycle) => void;
  /** Label of the disabled button when `onSubscribe` is missing (default: payment coming soon). */
  unavailableLabel?: string;
  /** The purchase of this plan is being opened. */
  subscribing?: boolean;
  /** The subscription is still loading, so what the button does is not known yet. */
  loading?: boolean;
  /** Extra content under the feature list, e.g. the test-only switch. */
  children?: ReactNode;
}

/** One plan of the "Plan y pagos" screen: name, price for the chosen cycle, what it includes and its action. */
export function PlanCard({ plan, cycle, isCurrent, onSubscribe, unavailableLabel, subscribing = false, loading = false, children }: PlanCardProps) {
  const isPaid = planChargeCents(plan, "monthly") > 0;
  const annual = isPaid && cycle === "annual";
  const monthlyEquivalent = formatArs(planMonthlyEquivalentCents(plan, cycle));
  return (
    <section
      aria-labelledby={`plan-${plan}`}
      className={cn(
        "flex flex-col gap-6 rounded-2xl border bg-white p-6 sm:p-8",
        plan === "basic" ? "border-2 border-primary bg-primary-soft" : "border-line",
      )}
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-3">
          <h2 id={`plan-${plan}`} className="m-0 font-display text-[28px] font-bold">
            {planName(plan)}
          </h2>
          {plan === "basic" && (
            <span className="rounded-full bg-primary px-2.5 py-[5px] text-xs font-bold text-white">Más elegido</span>
          )}
        </div>
        <span className="text-sm text-muted">{planTagline(plan)}</span>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline gap-x-2.5">
          <span className="font-display text-[56px] font-bold leading-none">{monthlyEquivalent}</span>
          <span className="text-sm text-muted">/ mes</span>
          {annual && (
            <span className="text-lg text-muted line-through">
              <span className="sr-only">Precio mensual: </span>
              {formatArs(planChargeCents(plan, "monthly"))}
            </span>
          )}
        </div>
        <span className="text-sm text-muted">
          {!isPaid
            ? "Sin tarjeta, sin vencimiento"
            : annual
              ? `${formatArs(planChargeCents(plan, "annual"))} una vez por año`
              : "Facturación mensual"}
        </span>
        {annual && (
          <span className="self-start rounded-full bg-success-soft px-2.5 py-1 text-[13px] font-bold text-success">
            Ahorrás {formatArs(planAnnualSavingsCents(plan))} al año
          </span>
        )}
        {PLAN_LIMITS[plan].extraLocales && (
          <span className="text-sm text-muted">
            Local extra: +
            {formatArs(cycle === "annual" ? EXTRA_LOCAL_PRICE.annualMonthlyCents : EXTRA_LOCAL_PRICE.monthlyCents)} / mes
          </span>
        )}
      </div>

      {isCurrent ? (
        <Button variant="outline" disabled>
          Tu plan actual
        </Button>
      ) : isPaid && loading ? (
        <SkeletonRegion label="Cargando tu suscripción">
          <Skeleton className="h-11" />
        </SkeletonRegion>
      ) : (
        isPaid && (
          <Button disabled={!onSubscribe} loading={subscribing} onClick={() => onSubscribe?.(plan, cycle)}>
            {onSubscribe ? `Pasar a ${planName(plan)}` : (unavailableLabel ?? "Pago disponible pronto")}
          </Button>
        )
      )}

      <div className={cn("h-px", plan === "basic" ? "bg-calco" : "bg-line")} />

      <ul className="m-0 flex list-none flex-col gap-3.5 p-0 text-[15px]">
        {planFeatures(plan).map((feature) => (
          <li key={feature} className="flex items-start gap-3">
            <span aria-hidden="true" className="font-bold text-primary">
              ✓
            </span>
            {feature}
          </li>
        ))}
      </ul>
      {children}
    </section>
  );
}
