import { Link } from "react-router";
import { useMyRestaurant } from "@/lib/restaurant";

/** Read-only notice of a locale a plan downgrade paused (spec 20c); the API refuses every write in it. */
export function PausedBanner() {
  const { data: restaurant } = useMyRestaurant();
  if (!restaurant?.paused) return null;
  return (
    <div
      role="status"
      className="mx-auto mb-6 flex w-full max-w-[1000px] flex-wrap items-center justify-between gap-3 rounded-xl border border-warning bg-warning-soft px-4 py-3 text-sm text-ink"
    >
      <p className="m-0 min-w-0 flex-1 basis-64">
        <b>Este local está pausado.</b> Podés ver todo, pero no cambiar nada, y tus clientes ven que no está disponible.
        {!restaurant.isOwner && " Hablá con el dueño."}
      </p>
      {restaurant.isOwner && (
        <Link
          to="/plan"
          className="inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-bold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          Ver planes
        </Link>
      )}
    </div>
  );
}
