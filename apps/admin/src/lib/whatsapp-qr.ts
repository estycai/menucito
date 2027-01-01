import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { WhatsappIntegration, WhatsappQrLinkError, WhatsappQrStatus } from "@menucito/shared";
import { NOTIFICATIONS_KEY } from "./notifications";
import { RESTAURANT_KEY, api } from "./restaurant";
import { WHATSAPP_KEY, WHATSAPP_NOTICE_CONFIG_KEY } from "./whatsapp";

/** WhatsApp by QR (change 29a, part 2). */

const PATH = "/api/integrations/whatsapp/qr";
// Not under `WHATSAPP_KEY`: refreshing the page data must not ask for the QR again.
const WHATSAPP_QR_KEY = ["whatsapp-qr"] as const;
const POLL_MS = 2_000;

/** A code can be asked again after this long: WhatsApp refuses many in a row. */
export const NEW_CODE_AFTER_MS = 60_000;

function refreshWhatsapp(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: WHATSAPP_NOTICE_CONFIG_KEY });
  void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
}

/** The live QR or code. Only while its dialog is open, and forgotten as soon as it closes. */
export function useWhatsappQrStatus(enabled: boolean) {
  return useQuery({
    queryKey: WHATSAPP_QR_KEY,
    queryFn: () => api<WhatsappQrStatus>(PATH),
    enabled,
    refetchInterval: POLL_MS,
    staleTime: 0,
    gcTime: 0,
  });
}

/** Asks for a QR, or for a code when there is a phone. */
export function useStartWhatsappQr() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (phone?: string) => {
      await queryClient.cancelQueries({ queryKey: WHATSAPP_QR_KEY });
      return api<WhatsappQrStatus>(PATH, { method: "POST", body: JSON.stringify({ phone }) });
    },
    onSuccess: (status) => queryClient.setQueryData(WHATSAPP_QR_KEY, status),
  });
}

/** The number was linked: everything that shows it reads it again. */
export function useWhatsappQrLinked() {
  const queryClient = useQueryClient();
  return () => {
    refreshWhatsapp(queryClient);
    void queryClient.invalidateQueries({ queryKey: WHATSAPP_KEY });
    // The linked number is now the local's WhatsApp.
    void queryClient.invalidateQueries({ queryKey: RESTAURANT_KEY });
  };
}

export function useSetWhatsappQrAutoSend() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (autoSend: boolean) =>
      api<WhatsappIntegration>(PATH, { method: "PATCH", body: JSON.stringify({ autoSend }) }),
    onSuccess: (saved) => {
      queryClient.setQueryData(WHATSAPP_KEY, saved);
      refreshWhatsapp(queryClient);
    },
  });
}

export function useDisconnectWhatsappQr() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<WhatsappIntegration>(PATH, { method: "DELETE" }),
    onSuccess: (saved) => {
      queryClient.setQueryData(WHATSAPP_KEY, saved);
      refreshWhatsapp(queryClient);
    },
  });
}

const LINK_ERRORS: Readonly<Record<WhatsappQrLinkError, string>> = {
  expired: "Pasó el tiempo para conectar. Generá uno nuevo.",
  failed: "No pudimos hablar con WhatsApp. Probá de nuevo.",
  code_refused: "WhatsApp no nos dio el código. Revisá el número o usá el QR.",
  passkey: "WhatsApp pide una confirmación extra que por acá no se puede hacer. Usá WhatsApp Business.",
  in_use: "Ese número ya está conectado en otro local.",
  logged_out: "WhatsApp cerró la sesión. Generá uno nuevo.",
  replaced: "La sesión se abrió en otro lugar. Probá de nuevo.",
  restricted: "WhatsApp restringió este número. Mirá en el celular el motivo y hasta cuándo.",
  gone: "La conexión se canceló. Probá de nuevo.",
};

/** What the dialog shows for a live status. */
export type QrStep =
  | { kind: "waiting" }
  | { kind: "qr"; image: string }
  | { kind: "code"; code: string }
  | { kind: "pairing" }
  | { kind: "connected" }
  | { kind: "error"; message: string };

export function qrStep(status: WhatsappQrStatus | undefined): QrStep {
  if (!status) return { kind: "waiting" };
  const { session, link } = status;
  if (session?.status === "connected") return { kind: "connected" };
  if (link.error) return { kind: "error", message: LINK_ERRORS[link.error] };
  if (link.state === "qr" && link.qr) return { kind: "qr", image: link.qr };
  if (link.state === "code" && link.code) return { kind: "code", code: link.code };
  if (link.state === "connected" && session?.status === "restricted") {
    return { kind: "error", message: session.statusDetail ?? LINK_ERRORS.restricted };
  }
  if (link.state === "pairing" || link.state === "connected" || link.state === "reconnecting") return { kind: "pairing" };
  if (link.state === "idle") return { kind: "error", message: LINK_ERRORS.expired };
  return { kind: "waiting" };
}

/** "ABCD1234" as WhatsApp shows it: "ABCD-1234". */
export const formatPairingCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;
