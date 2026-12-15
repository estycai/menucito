import { useState } from "react";
import { PLAN_IDS, isPlanId, type BillingCycle, type LocaleSummary, type PlanId } from "@menucito/shared";
import { PlanCard } from "@/components/PlanCard";
import { PlanComparison } from "@/components/PlanComparison";
import { Button } from "@/components/ui/button";
import { KeepLocalesDialog } from "@/components/KeepLocalesDialog";
import { PLAN_SWITCH_ENABLED } from "@/lib/config";
import { useChangePlan } from "@/lib/plan";
import { planName } from "@/lib/plans";
import { ApiError, useMyRestaurant } from "@/lib/restaurant";
import { cn } from "@/lib/utils";

/** A downgrade that needs the owner to pick which locales stay active (409 `LOCALES_OVER_LIMIT`). */
interface PendingDowngrade {
  plan: PlanId;
  locales: LocaleSummary[];
  maxLocales: number;
}

function overLimitOf(error: unknown): { locales: LocaleSummary[]; maxLocales: number } | null {
  if (!(error instanceof ApiError) || error.code !== "LOCALES_OVER_LIMIT") return null;
  return error.locales && error.maxLocales !== undefined ? { locales: error.locales, maxLocales: error.maxLocales } : null;
}

/**
 * "Plan y pagos": the current plan, a monthly/annual toggle, the three plans side by side and a
 * comparison table. While payments do not exist, a build flag (`VITE_PLAN_SWITCH`) shows a free
 * switch; Mercado Pago will replace it by passing `onSubscribe` to `PlanCard`.
 */
export function PlanPage() {
  // `RequireRestaurant` guarantees the restaurant is loaded.
  const { data: restaurant } = useMyRestaurant();
  const changePlan = useChangePlan();
  const [cycle, setCycle] = useState<BillingCycle>("annual");
  const [downgrade, setDowngrade] = useState<PendingDowngrade | null>(null);
  if (!restaurant) return null;

  const currentName = planName(restaurant.plan);
  const { used, max } = restaurant.account.localesUsage;

  function switchTo(plan: PlanId, keepRestaurantIds?: string[]) {
    changePlan.mutate(
      { plan, keepRestaurantIds },
      {
        onSuccess: () => setDowngrade(null),
        onError: (error) => {
          const over = overLimitOf(error);
          if (over) setDowngrade({ plan, ...over });
        },
      },
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-5">
        <div className="flex flex-col gap-2">
          <h1 className="m-0 font-display text-[28px] font-extrabold sm:text-[32px]">Plan y pagos</h1>
          <p className="m-0 text-[15px]">
            Tu plan actual: <strong>Plan {currentName}</strong>
          </p>
          <p className="m-0 text-sm text-muted">
            Locales: {used} de {max ?? "ilimitados"}
            {restaurant.account.extraLocales > 0 &&
              ` (${restaurant.account.extraLocales} ${restaurant.account.extraLocales === 1 ? "extra" : "extras"})`}
          </p>
        </div>
        <CycleToggle cycle={cycle} onChange={setCycle} />
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {PLAN_IDS.map((plan) => {
          const isCurrent = plan === (isPlanId(restaurant.plan) ? restaurant.plan : "free");
          return (
            <PlanCard key={plan} plan={plan} cycle={cycle} isCurrent={isCurrent}>
              {PLAN_SWITCH_ENABLED && !isCurrent && (
                <SwitchPlan
                  plan={plan}
                  pending={changePlan.isPending}
                  failed={changePlan.isError && !overLimitOf(changePlan.error)}
                  onSwitch={() => switchTo(plan)}
                />
              )}
            </PlanCard>
          );
        })}
      </div>

      <PlanComparison />

      {downgrade && (
        <KeepLocalesDialog
          locales={downgrade.locales}
          max={downgrade.maxLocales}
          pending={changePlan.isPending}
          error={changePlan.isError && !overLimitOf(changePlan.error) ? changePlan.error.message : null}
          onConfirm={(ids) => switchTo(downgrade.plan, ids)}
          onCancel={() => setDowngrade(null)}
        />
      )}

      <div className="flex flex-col gap-1.5 text-sm text-muted">
        <p className="m-0">Los precios están en pesos argentinos e incluyen impuestos.</p>
        <p className="m-0">
          Si bajás de plan no perdés nada: tus datos se guardan y lo que tu plan no incluye se oculta hasta que vuelvas.
        </p>
        {!PLAN_SWITCH_ENABLED && <p className="m-0">El pago de planes estará disponible pronto.</p>}
      </div>
    </div>
  );
}

interface CycleToggleProps {
  cycle: BillingCycle;
  onChange: (cycle: BillingCycle) => void;
}

/** Monthly / annual switch; the annual side carries the discount. */
function CycleToggle({ cycle, onChange }: CycleToggleProps) {
  const option = (value: BillingCycle) =>
    cn(
      "min-h-10 cursor-pointer rounded-full px-5 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
      cycle === value ? "bg-ink text-white" : "bg-transparent text-muted hover:text-ink",
    );
  return (
    <div role="group" aria-label="Frecuencia de pago" className="flex gap-1 rounded-full border border-line bg-tab p-1">
      <button type="button" aria-pressed={cycle === "monthly"} className={option("monthly")} onClick={() => onChange("monthly")}>
        Mensual
      </button>
      <button type="button" aria-pressed={cycle === "annual"} className={option("annual")} onClick={() => onChange("annual")}>
        Anual <span className={cycle === "annual" ? "text-duplicado" : "text-primary"}>ahorrás</span>
      </button>
    </div>
  );
}

interface SwitchPlanProps {
  plan: PlanId;
  pending: boolean;
  failed: boolean;
  onSwitch: () => void;
}

/** Test-only notice and button to move to `plan` for free. */
function SwitchPlan({ plan, pending, failed, onSwitch }: SwitchPlanProps) {
  return (
    <div className="mt-auto flex flex-col gap-3">
      <p className="m-0 text-[13px] text-muted">Modo de prueba: el cambio de plan es gratuito y no se cobra nada.</p>
      <Button variant="outline" disabled={pending} onClick={onSwitch}>
        {pending ? "Cambiando…" : `Cambiar a Plan ${planName(plan)}`}
      </Button>
      {failed && !pending && (
        <p role="alert" className="m-0 text-[13px] text-danger">
          No pudimos cambiar el plan. Probá de nuevo.
        </p>
      )}
    </div>
  );
}
