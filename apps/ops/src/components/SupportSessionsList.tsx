import { formatLocalDateTime, type SuperadminSupportSession } from "@menucito/shared";
import { Link } from "react-router";
import { useRevokeSupportSession } from "@/lib/api";

export function SupportSessionsList({
  sessions,
  showAccountLink = false,
}: {
  sessions: SuperadminSupportSession[];
  showAccountLink?: boolean;
}) {
  const revoke = useRevokeSupportSession();

  if (sessions.length === 0) {
    return <p className="m-0 text-sm text-muted">No hay sesiones de soporte activas.</p>;
  }

  return (
    <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
      {sessions.map((session) => (
        <li key={session.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
          <div className="flex flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-ink">
              <span>{session.restaurantName}</span>
              {showAccountLink && (
                <Link
                  to={`/cuentas/${session.accountId}`}
                  className="text-xs font-semibold text-link underline-offset-2 hover:underline"
                >
                  Ver cuenta ({session.accountName})
                </Link>
              )}
            </div>
            <p className="m-0 font-mono text-xs text-muted">
              {session.actorEmail} · vence {formatLocalDateTime(new Date(session.expiresAt).getTime())}
            </p>
          </div>
          <button
            type="button"
            disabled={revoke.isPending}
            onClick={() => revoke.mutate(session.id)}
            className="cursor-pointer rounded-md border border-danger px-3 py-1.5 text-xs font-bold text-danger transition hover:bg-danger-soft disabled:opacity-60"
          >
            Cortar sesión
          </button>
        </li>
      ))}
    </ul>
  );
}
