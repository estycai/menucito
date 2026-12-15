import { Link } from "react-router";
import { ordersLimitNotice } from "@/lib/orders-limit";
import { useMyRestaurant } from "@/lib/restaurant";
import { cn } from "@/lib/utils";

/** Owner-only notice of the monthly online-orders cap of the Gratis plan (spec 25). */
export function OrdersLimitBanner() {
  const { data: restaurant } = useMyRestaurant();
  if (!restaurant?.isOwner || restaurant.paused) return null;
  const notice = ordersLimitNotice(restaurant.ordersThisMonth ?? 0, restaurant.maxMonthlyOrders ?? null);
  if (!notice) return null;
  return (
    <div
      role="status"
      className={cn(
        "mx-auto mb-6 flex w-full max-w-[1000px] flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm text-ink",
        notice.reached ? "border-warning bg-warning-soft" : "border-line bg-white",
      )}
    >
      <p className="m-0 min-w-0 flex-1 basis-64">{notice.text}</p>
      <Link
        to="/plan"
        className="inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-bold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        Ver planes
      </Link>
    </div>
  );
}
