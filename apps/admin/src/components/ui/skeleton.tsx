import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Pulsing placeholder with the shape of what is loading. A block `span`, so it also fits inside text
 * and headings. Decorative: wrap it in `SkeletonRegion` so screen readers hear what is loading.
 */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn("block h-4 rounded-md bg-line motion-safe:animate-pulse", className)} />;
}

/** Loading area: announces `label` ("Cargando pedidos") once and shows the skeletons. */
export function SkeletonRegion({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div role="status" aria-busy="true" className={className}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

const times = (count: number) => Array.from({ length: count }, (_, index) => index);

/** Title and detail lines, the content of most cards and rows. */
function Lines() {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-2">
      <Skeleton className="w-2/5" />
      <Skeleton className="h-3 w-3/4" />
    </span>
  );
}

/** A list that is a table from `md` and cards on phones, like the real ones. */
export function SkeletonTable({ label, columns, rows = 6 }: { label: string; columns: number; rows?: number }) {
  return (
    <SkeletonRegion label={label}>
      <div className="hidden overflow-hidden rounded-2xl border border-line bg-white md:block">
        {times(rows + 1).map((row) => (
          <div key={row} className="flex items-center gap-6 border-b border-line px-4 py-4 last:border-b-0">
            {times(columns).map((column) => (
              <span key={column} className="min-w-0 flex-1">
                <Skeleton className={row === 0 ? "h-3 w-1/2" : column === 0 ? "w-full" : "w-3/4"} />
              </span>
            ))}
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-3 md:hidden">
        {times(Math.min(rows, 4)).map((row) => (
          <div key={row} className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4">
            <Lines />
            <Skeleton className="h-3 w-1/2" />
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}

/** Stacked bordered rows: options of a dialog, orders, deliveries. */
export function SkeletonList({ label, rows = 4, className }: { label: string; rows?: number; className?: string }) {
  return (
    <SkeletonRegion label={label} className={cn("flex flex-col gap-2", className)}>
      {times(rows).map((row) => (
        <div key={row} className="flex min-h-14 items-center gap-3 rounded-xl border border-line bg-white px-3.5 py-3">
          <Lines />
          <Skeleton className="w-16 shrink-0" />
        </div>
      ))}
    </SkeletonRegion>
  );
}

/** White cards with a title and some fields: settings, details and forms. */
export function SkeletonCards({
  label,
  cards = 2,
  fields = 2,
  className,
}: {
  label: string;
  cards?: number;
  fields?: number;
  className?: string;
}) {
  return (
    <SkeletonRegion label={label} className={cn("flex flex-col gap-5", className)}>
      {times(cards).map((card) => (
        <div key={card} className="flex flex-col gap-4 rounded-2xl border border-line bg-white p-4 sm:p-6">
          <Skeleton className="h-6 w-2/5" />
          {times(fields).map((field) => (
            <span key={field} className="flex flex-col gap-2">
              <Skeleton className="h-3 w-1/4" />
              <Skeleton className="h-11 w-full rounded-xl" />
            </span>
          ))}
        </div>
      ))}
    </SkeletonRegion>
  );
}

/** One solid block: a map, a chart or a preview. Give it the height of the real thing. */
export function SkeletonBlock({ label, className }: { label: string; className?: string }) {
  return (
    <SkeletonRegion label={label}>
      <Skeleton className={cn("w-full rounded-2xl", className)} />
    </SkeletonRegion>
  );
}
