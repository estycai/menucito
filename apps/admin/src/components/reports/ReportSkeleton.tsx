import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";

/** Any report tab while it loads: indicators, a chart and a table. */
export function ReportSkeleton({ label }: { label: string }) {
  return (
    <SkeletonRegion label={label} className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex h-28 flex-col gap-3 rounded-2xl border border-line bg-white p-4">
            <Skeleton className="w-1/2" />
            <Skeleton className="h-7 w-3/4" />
          </div>
        ))}
      </div>
      <Skeleton className="h-72 rounded-2xl" />
      <Skeleton className="h-56 rounded-2xl" />
    </SkeletonRegion>
  );
}
