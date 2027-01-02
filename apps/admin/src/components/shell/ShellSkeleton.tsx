import { BrandLogo } from "@/components/BrandLogo";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";

/** The panel while the session and the local load: same sidebar, top bar and gutters as `AdminShell`. */
export function ShellSkeleton() {
  return (
    <SkeletonRegion label="Cargando tu panel" className="min-h-screen bg-bg lg:flex">
      <div className="hidden h-screen w-60 shrink-0 flex-col gap-6 border-r border-line bg-white p-4 lg:flex">
        <BrandLogo className="h-7 self-start text-primary" />
        <Skeleton className="h-14 rounded-xl" />
        <div className="flex flex-col gap-6 px-3 pt-2">
          {["w-24", "w-20", "w-28", "w-16", "w-24", "w-32", "w-20"].map((width, index) => (
            <Skeleton key={index} className={width} />
          ))}
        </div>
      </div>
      <div className="flex h-14 items-center justify-between border-b border-line bg-white px-4 lg:hidden">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="size-8" />
      </div>
      <div className="min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-5">
          <Skeleton className="h-9 w-48" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Skeleton className="h-28 rounded-2xl" />
            <Skeleton className="h-28 rounded-2xl" />
            <Skeleton className="h-28 rounded-2xl" />
          </div>
          <Skeleton className="h-72 rounded-2xl" />
        </div>
      </div>
    </SkeletonRegion>
  );
}
