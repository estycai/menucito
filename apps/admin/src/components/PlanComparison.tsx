import { PLAN_IDS } from "@menucito/shared";
import { planComparison, planName, type ComparisonCell } from "@/lib/plans";
import { cn } from "@/lib/utils";

function Cell({ value, label }: { value: ComparisonCell; label: string }) {
  if (value === true) {
    return (
      <span className="font-bold text-primary">
        <span aria-hidden="true">✓</span>
        <span className="sr-only">{label}: incluido</span>
      </span>
    );
  }
  if (value === false) {
    return (
      <span className="text-switch-off">
        <span aria-hidden="true">✕</span>
        <span className="sr-only">{label}: no incluido</span>
      </span>
    );
  }
  if (value === "soon") {
    return <span className="rounded-full bg-warning-soft px-2.5 py-1 text-xs font-bold text-warning">Próximamente</span>;
  }
  return <span>{value.text}</span>;
}

/** Table that compares the three plans feature by feature. */
export function PlanComparison() {
  return (
    <section aria-labelledby="plan-compare" className="flex flex-col gap-4">
      <h2 id="plan-compare" className="m-0 font-display text-[26px] font-bold">
        Compará los planes
      </h2>
      <div className="overflow-x-auto rounded-2xl border border-line bg-white">
        <table className="w-full min-w-[640px] border-collapse text-left text-[15px]">
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className="px-6 py-4 text-sm font-normal text-muted">
                Funciones
              </th>
              {PLAN_IDS.map((plan) => (
                <th key={plan} scope="col" className={cn("px-6 py-4 font-bold", plan === "basic" && "text-primary")}>
                  {planName(plan)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {planComparison().map((row) => (
              <tr key={row.label} className="border-b border-line-soft last:border-b-0">
                <th scope="row" className="px-6 py-4 font-normal">
                  {row.label}
                </th>
                {PLAN_IDS.map((plan) => (
                  <td key={plan} className="px-6 py-4">
                    <Cell value={row.cells[plan]} label={`${row.label}, ${planName(plan)}`} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
