import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import {
  formatDayMonthAr,
  PLAN_IDS,
  isPlanId,
  SUPERADMIN_MESSAGES,
  type BillingCycle,
  type LocaleSummary,
  type PaidPlanId,
  type PlanId,
} from "@menucito/shared";
import { ChangePlanDialog, billingDateAr } from "@/components/billing/ChangePlanDialog";
import { SubscriptionPanel } from "@/components/billing/SubscriptionPanel";
import { PlanCard } from "@/components/PlanCard";
import { PlanComparison } from "@/components/PlanComparison";
import { Button } from "@/components/ui/button";
import { KeepLocalesDialog } from "@/components/KeepLocalesDialog";
import { useBilling, useCheckout, useConfirmChange } from "@/lib/billing";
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
 * "Plan y pagos": the current plan, the Mercado Pago subscription (21c), a monthly/annual toggle, the
 * three plans side by side and a comparison table. A paid plan is bought through Mercado Pago's
 * checkout; Mercado Pago sends the owner back here (`preapproval_id` in the URL) and the page polls
 * until the first charge lands. The build flag `VITE_PLAN_SWITCH` keeps the free test switch.
 */
export function PlanPage() {
  // `RequireRestaurant` guarantees the restaurant is loaded.
  const { data: restaurant } = useMyRestaurant();
  const changePlan = useChangePlan();
  const [searchParams] = useSearchParams();
  const billing = useBilling({ awaitingPayment: searchParams.has("preapproval_id") });
  const checkout = useCheckout();
  const confirmChange = useConfirmChange();
  const [cycleChoice, setCycle] = useState<BillingCycle | null>(null);
  const [downgrade, setDowngrade] = useState<PendingDowngrade | null>(null);
  const [changingTo, setChangingTo] = useState<PaidPlanId | null>(null);
  const backFromChange = searchParams.has("cambio");
  const { mutate: confirmMutate } = confirmChange;

  // Back from paying a plan difference (change 26): look for the payment a few times until it shows up.
  useEffect(() => {
    if (!backFromChange) return;
    let tries = 0;
    const check = () => {
      tries++;
      confirmMutate(undefined, {
        onSuccess: (summary) => {
          if (!summary.pendingChange) window.clearInterval(timer);
        },
      });
      if (tries >= 12) window.clearInterval(timer);
    };
    const timer = window.setInterval(check, 5000);
    check();
    return () => window.clearInterval(timer);
  }, [backFromChange, confirmMutate]);

  if (!restaurant) return null;

  const currentName = planName(restaurant.plan);
  const manualPaidUntil = billing.data?.manualPaidUntil ?? null;
  const subscription = billing.data?.subscription ?? null;
  const subscribed = subscription !== null && subscription.status !== "pending";
  // Change 26: an active, paid, not-cancelled subscription changes plan without cancelling (same cycle only).
  const changeable =
    !manualPaidUntil &&
    billing.data?.available === true &&
    subscription !== null &&
    subscription.status === "authorized" &&
    subscription.paidUntil !== null &&
    !subscription.cancelRequested;
  const cycle: BillingCycle = cycleChoice ?? subscription?.cycle ?? "annual";
  const canSubscribe = !manualPaidUntil && billing.data?.available === true && !subscribed && !checkout.isPending;
  const unavailableLabel = manualPaidUntil
    ? `Pago hasta el ${formatDayMonthAr(manualPaidUntil)}`
    : subscribed
      ? subscription?.cancelRequested && subscription.paidUntil
        ? `Disponible desde el ${billingDateAr(subscription.paidUntil)}`
        : "Esperando el primer cobro"
      : checkout.isPending
        ? "Abriendo Mercado Pago…"
        : billing.data && !billing.data.available
          ? "Pago disponible pronto"
          : undefined;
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

      {manualPaidUntil && (
        <section className="rounded-2xl border border-line bg-primary-soft px-6 py-4 text-sm text-ink">
          <p className="m-0 font-semibold">
            {SUPERADMIN_MESSAGES.manualPlanActive(formatDayMonthAr(manualPaidUntil))}
          </p>
        </section>
      )}

      {billing.data && <SubscriptionPanel summary={billing.data} />}
      {checkout.isError && (
        <p role="alert" className="m-0 text-sm text-danger">
          {checkout.error.message || "No pudimos abrir Mercado Pago. Probá de nuevo."}
        </p>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {PLAN_IDS.map((plan) => {
          const isCurrent = plan === (isPlanId(restaurant.plan) ? restaurant.plan : "free");
          let onSubscribe: ((paid: PlanId, chosen: BillingCycle) => void) | undefined = canSubscribe
            ? (paid, chosen) => checkout.mutate({ plan: paid as PaidPlanId, cycle: chosen })
            : undefined;
          let label = unavailableLabel;
          if (changeable && subscription) {
            onSubscribe = undefined;
            if (subscription.nextPlan === plan) label = `Pasás a ${planName(plan)} el ${billingDateAr(subscription.paidUntil!)}`;
            else if (billing.data?.pendingChange?.plan === plan) label = "Falta pagar la diferencia";
            else if (cycle !== subscription.cycle)
              label = `Para pasar a ${cycle === "annual" ? "anual" : "mensual"}, cancelá la renovación`;
            else onSubscribe = (paid) => setChangingTo(paid as PaidPlanId);
          }
          return (
            <PlanCard key={plan} plan={plan} cycle={cycle} isCurrent={isCurrent} onSubscribe={onSubscribe} unavailableLabel={label} subscribing={checkout.isPending && checkout.variables?.plan === plan} loading={billing.isLoading}>
              {PLAN_SWITCH_ENABLED && !isCurrent && (
                <SwitchPlan
                  plan={plan}
                  pending={changePlan.isPending}
                  switching={changePlan.isPending && changePlan.variables?.plan === plan}
                  failed={changePlan.isError && !overLimitOf(changePlan.error)}
                  onSwitch={() => switchTo(plan)}
                />
              )}
            </PlanCard>
          );
        })}
      </div>

      <PlanComparison />

      {changingTo && <ChangePlanDialog plan={changingTo} usedLocales={used} onClose={() => setChangingTo(null)} />}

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
        <p className="m-0">El cobro es automático con Mercado Pago. Podés cancelar la renovación cuando quieras.</p>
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
  /** The change in progress is the one to this plan. */
  switching: boolean;
  failed: boolean;
  onSwitch: () => void;
}

/** Test-only notice and button to move to `plan` for free. */
function SwitchPlan({ plan, pending, switching, failed, onSwitch }: SwitchPlanProps) {
  return (
    <div className="mt-auto flex flex-col gap-3">
      <p className="m-0 text-[13px] text-muted">Modo de prueba: el cambio de plan es gratuito y no se cobra nada.</p>
      <Button variant="outline" disabled={pending} loading={switching} onClick={onSwitch}>
        {switching ? "Cambiando…" : `Cambiar a Plan ${planName(plan)}`}
      </Button>
      {failed && !pending && (
        <p role="alert" className="m-0 text-[13px] text-danger">
          No pudimos cambiar el plan. Probá de nuevo.
        </p>
      )}
    </div>
  );
}
