import { Navigate, Outlet, useSearchParams } from "react-router";
import type { PermissionKey } from "@menucito/shared";
import { MemberInactive } from "@/components/MemberInactive";
import { NoAccess } from "@/components/NoAccess";
import { NoLocales } from "@/components/NoLocales";
import { ProLock } from "@/components/ProLock";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { ShellSkeleton } from "@/components/shell/ShellSkeleton";
import { planHas, requiredPlanFor, type PlanFeature } from "@/lib/plans";
import { useAccess } from "@/lib/access";
import { ApiError, useActiveRestaurantId, useMyRestaurant } from "@/lib/restaurant";
import { useSession } from "@/lib/session";

/** Login, sign-up and onboarding while the session loads: the form only, without the panel around it. */
function FormLoading() {
  return (
    <SkeletonRegion label="Cargando" className="flex min-h-screen items-center justify-center px-6">
      <div className="flex w-full max-w-[400px] flex-col gap-5">
        <Skeleton className="h-9 w-3/5" />
        <Skeleton className="h-11 rounded-xl" />
        <Skeleton className="h-11 rounded-xl" />
        <Skeleton className="h-11 rounded-xl" />
      </div>
    </SkeletonRegion>
  );
}

function LoadError() {
  return (
    <div role="alert" className="flex min-h-screen items-center justify-center px-8 text-center text-danger">
      No pudimos cargar tu local. Recargá la página para intentar de nuevo.
    </div>
  );
}

/**
 * Redirects to /login when there is no session. The app tree is keyed by the tab's active locale, so
 * switching locales remounts every screen instead of leaving one on the previous locale's data (spec 20a).
 */
export function RequireAuth() {
  const { data: session, isPending } = useSession();
  const activeRestaurantId = useActiveRestaurantId();
  const [params] = useSearchParams();
  if (isPending) return <ShellSkeleton />;
  if (!session) {
    const supportError = params.get("supportError");
    const target = supportError ? `/login?supportError=${encodeURIComponent(supportError)}` : "/login";
    return <Navigate to={target} replace />;
  }
  return <Outlet key={activeRestaurantId ?? "no-locale"} />;
}

/** Login/sign-up pages: logged-in users go straight to the app. */
export function GuestOnly() {
  const { data: session, isPending } = useSession();
  if (isPending) return <FormLoading />;
  if (session) return <Navigate to="/" replace />;
  return <Outlet />;
}

/**
 * App pages that need a restaurant: users without one go to /onboarding, and a deactivated member sees
 * their own screen (the API answers 403 `MEMBER_INACTIVE` to everything else). Use inside `RequireAuth`.
 */
export function RequireRestaurant() {
  const { data: restaurant, isPending, isError, error } = useMyRestaurant();
  if (isPending) return <ShellSkeleton />;
  if (error instanceof ApiError && error.code === "NO_LOCALES") return <NoLocales />;
  if (isError) return <LoadError />;
  if (!restaurant) return <Navigate to="/onboarding" replace />;
  if (!restaurant.access.active) return <MemberInactive />;
  return <Outlet />;
}

/**
 * A section that needs a permission (or the owner): a member without it sees "No tenés acceso" and the
 * section never mounts, so it fires no request. Use inside `RequireRestaurant`.
 */
export function RequirePermission({
  permission,
  ownerOnly = false,
  hideInSupport = false,
}: {
  permission?: PermissionKey;
  ownerOnly?: boolean;
  hideInSupport?: boolean;
}) {
  const { can, isOwner } = useAccess();
  const { data: restaurant } = useMyRestaurant();
  const isSupport = Boolean(restaurant?.support);
  if (hideInSupport && isSupport) return <NoAccess />;
  const allowed = ownerOnly ? isOwner || isSupport : permission ? can(permission) : true;
  return allowed ? <Outlet /> : <NoAccess />;
}

/**
 * A section only a courier may open (change 13, "Mis repartos"): it follows the `is_courier` mark, not a
 * permission, so a member without the mark sees "No tenés acceso". Use inside `RequireRestaurant`.
 */
export function RequireCourier() {
  const { access } = useAccess();
  return access?.active && access.isCourier ? <Outlet /> : <NoAccess />;
}

/**
 * A section that needs a plan feature (spec 25): on a plan without it the section never mounts (so it fires
 * no request the API would refuse with 403 `PLAN_FEATURE`) and shows the lock with "Ver planes".
 */
export function RequirePlanFeature({ feature, title, description }: { feature: PlanFeature; title: string; description: string }) {
  const { data: restaurant } = useMyRestaurant();
  if (!restaurant || planHas(restaurant.account.plan, feature)) return <Outlet />;
  return (
    <div className="mx-auto w-full max-w-[720px]">
      <ProLock title={title} description={description} plan={requiredPlanFor(feature)} />
    </div>
  );
}

/** Onboarding: users who already have a restaurant go to /. Use inside `RequireAuth`. */
export function RequireNoRestaurant() {
  const { data: restaurant, isPending, isError, error } = useMyRestaurant();
  if (isPending) return <FormLoading />;
  if (error instanceof ApiError && error.code === "NO_LOCALES") return <Navigate to="/" replace />;
  if (isError) return <LoadError />;
  if (restaurant) return <Navigate to="/" replace />;
  return <Outlet />;
}
