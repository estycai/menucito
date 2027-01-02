import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@/components/ui/spinner";
import { authClient, unwrap } from "@/lib/auth-client";
import { useMyRestaurant } from "@/lib/restaurant";
import { clearSession } from "@/lib/session";

function formatRemaining(expiresAtMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000));
  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, "0")}m`;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

/**
 * Fixed top banner shown throughout the admin while signed in via a support session (spec 27).
 * Shows the active locale, audit notice, live countdown, and "Salir de modo soporte".
 */
export function SupportBanner() {
  const { data: restaurant } = useMyRestaurant();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [nowMs, setNowMs] = useState(() => Date.now());

  const support = restaurant?.support ?? null;
  const expiresAtMs = support ? new Date(support.expiresAt).getTime() : 0;

  useEffect(() => {
    if (!support) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [support]);

  const exitSupport = useMutation({
    mutationFn: async () => unwrap(await authClient.signOut()),
    onSuccess: () => {
      clearSession(queryClient);
      navigate("/login?supportExited=1", { replace: true });
    },
  });

  if (!support) return null;

  return (
    <div
      role="status"
      className="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-3 border-b-2 border-[#121528] bg-[#F4DE6E] px-4 py-2.5 text-sm text-[#121528]"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-extrabold">Modo soporte · {support.restaurantName}</span>
        <span className="text-xs font-medium opacity-85">Todo lo que cambies queda registrado.</span>
      </div>
      <div className="flex items-center gap-3">
        <span className="font-mono text-xs font-bold tabular-nums">
          Quedan {formatRemaining(expiresAtMs, nowMs)}
        </span>
        <button
          type="button"
          disabled={exitSupport.isPending}
          onClick={() => exitSupport.mutate()}
          className="cursor-pointer rounded-md border border-[#121528] bg-[#121528] px-3 py-1.5 text-xs font-bold text-white transition hover:opacity-90 disabled:opacity-60"
        >
          {exitSupport.isPending && <Spinner />}
          {exitSupport.isPending ? "Saliendo…" : "Salir de modo soporte"}
        </button>
      </div>
    </div>
  );
}
