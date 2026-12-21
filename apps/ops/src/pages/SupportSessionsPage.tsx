import { SupportSessionsList } from "@/components/SupportSessionsList";
import { useSupportSessions } from "@/lib/api";

export function SupportSessionsPage() {
  const { data: sessions, isPending, isError, error } = useSupportSessions();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="m-0 font-display text-2xl font-extrabold text-ink sm:text-3xl">Sesiones de soporte</h1>
        <p className="m-0 mt-1 text-sm text-muted">Sesiones activas en las admins de los clientes (máximo 2 horas).</p>
      </div>

      <section className="rounded-2xl border border-line bg-white p-5">
        {isPending ? (
          <p className="m-0 text-sm text-muted">Cargando sesiones…</p>
        ) : isError ? (
          <p role="alert" className="m-0 text-sm text-danger">
            {error.message}
          </p>
        ) : (
          <SupportSessionsList sessions={sessions} showAccountLink />
        )}
      </section>
    </div>
  );
}
