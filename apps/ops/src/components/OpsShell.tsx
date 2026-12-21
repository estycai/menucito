import { Link, Outlet, useLocation } from "react-router";
import { useSupportSessions } from "@/lib/api";

const NAV_ITEMS = [
  { id: "accounts", label: "Clientes", to: "/" },
  { id: "sessions", label: "Sesiones de soporte", to: "/sesiones" },
  { id: "audit", label: "Auditoría", to: "/auditoria" },
] as const;

/** Dark-sidebar shell (`#121528`) so the ops panel never gets confused with a client's admin. */
export function OpsShell() {
  const { pathname } = useLocation();
  const { data: sessions } = useSupportSessions();
  const activeCount = sessions?.length ?? 0;

  return (
    <div className="min-h-screen bg-bg text-ink lg:flex">
      <aside className="flex w-full shrink-0 flex-col justify-between bg-[#121528] px-4 py-5 text-white lg:sticky lg:top-0 lg:h-screen lg:w-60">
        <div className="flex flex-col gap-6">
          <div className="flex items-center justify-between px-2">
            <div>
              <p className="m-0 font-display text-lg font-extrabold tracking-tight text-white">Sale Comanda</p>
              <span className="inline-block rounded bg-[#F4DE6E] px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[#121528]">
                Ops · Superadmin
              </span>
            </div>
          </div>

          <nav aria-label="Operaciones" className="flex flex-row gap-1 overflow-x-auto lg:flex-col">
            {NAV_ITEMS.map((item) => {
              const isActive =
                item.to === "/"
                  ? pathname === "/" || pathname.startsWith("/cuentas/")
                  : pathname.startsWith(item.to);
              return (
                <Link
                  key={item.id}
                  to={item.to}
                  aria-current={isActive ? "page" : undefined}
                  className={`flex min-h-10 items-center justify-between gap-2 rounded-md px-3 text-sm font-semibold transition ${
                    isActive
                      ? "bg-white/15 text-white"
                      : "text-white/75 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <span>{item.label}</span>
                  {item.id === "sessions" && activeCount > 0 && (
                    <span className="rounded-full bg-[#F4DE6E] px-2 py-0.5 font-mono text-[11px] font-bold text-[#121528]">
                      {activeCount}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>
        </div>

        <p className="m-0 hidden px-2 font-mono text-[11px] text-white/45 lg:block">
          Panel interno · Acceso restringido
        </p>
      </aside>

      <main className="min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto w-full max-w-[1160px]">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
