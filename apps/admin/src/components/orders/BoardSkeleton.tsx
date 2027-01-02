import { BOARD_COLUMNS } from "@/lib/board-dnd";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";

/** The "Activos" board while it loads: the real columns with placeholder cards. */
export function BoardSkeleton() {
  return (
    <SkeletonRegion label="Cargando pedidos" className="lg:-mx-1 lg:overflow-x-auto lg:px-1 lg:pb-2">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[repeat(5,minmax(11rem,1fr))] lg:gap-3">
        {BOARD_COLUMNS.map((column) => (
          <div key={column.status} className="flex min-w-0 flex-col gap-3 rounded-2xl border border-line bg-bg/50 p-4">
            <span className="text-base font-extrabold">{column.label}</span>
            <OrderCardSkeletons />
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}

export function OrderCardSkeletons() {
  return (
    <>
      {[0, 1].map((card) => (
        <div key={card} className="flex flex-col gap-2.5 rounded-xl border border-line bg-white p-4">
          <Skeleton className="w-1/2" />
          <Skeleton className="h-3 w-3/4" />
          <Skeleton className="h-3 w-2/5" />
        </div>
      ))}
    </>
  );
}
