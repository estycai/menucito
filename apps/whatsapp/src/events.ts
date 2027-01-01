import type { WhatsappQrEvent, WhatsappQrEventReply } from "@menucito/shared";
import { signedHeaders } from "./signature.ts";
import type { Store } from "./store.ts";

const EVENTS_PATH = "/api/webhooks/whatsapp-qr";
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RETRY_MS = 60_000;
/** An older "the customer wrote" no longer opens the 24-hour window. */
const INBOUND_LIFETIME_MS = 24 * 60 * 60 * 1000;

export type PostEvent = (event: WhatsappQrEvent) => Promise<{ status: number; reply: WhatsappQrEventReply | null }>;

export function httpPostEvent(apiUrl: string, secret: string): PostEvent {
  return async (event) => {
    const body = JSON.stringify(event);
    const response = await fetch(`${apiUrl}${EVENTS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...signedHeaders(secret, "POST", EVENTS_PATH, body) },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { status: response.status, reply: response.ok ? ((await response.json()) as WhatsappQrEventReply) : null };
  };
}

interface EventSenderOptions {
  store: Store;
  post: PostEvent;
  onReply: (event: WhatsappQrEvent, reply: WhatsappQrEventReply) => void;
  log: (message: string) => void;
  now: () => number;
}

/** Delivers the stored events in order, one at a time per local, retrying while the API does not answer. */
export function createEventSender({ store, post, onReply, log, now }: EventSenderOptions) {
  const busy = new Set<string>();
  const waits = new Map<string, { until: number; delay: number }>();

  async function deliver(restaurantId: string): Promise<void> {
    if (busy.has(restaurantId) || (waits.get(restaurantId)?.until ?? 0) > now()) return;
    busy.add(restaurantId);
    try {
      for (let next = store.nextEvent(restaurantId); next; next = store.nextEvent(restaurantId)) {
        const { seq, event } = next;
        if (event.type === "inbound" && now() - event.at > INBOUND_LIFETIME_MS) {
          store.deleteEvent(seq);
          continue;
        }
        const status = await post(event).then(
          ({ status, reply }) => {
            if (!reply) return status;
            store.deleteEvent(seq);
            onReply(event, reply);
            return 200;
          },
          () => 0,
        );
        if (status === 200) {
          waits.delete(restaurantId);
          continue;
        }
        if (status === 400 || status === 413 || status === 422) {
          // The API will never take this one: keeping it would block the ones behind.
          log(`event ${event.type} refused by the API (${status}), dropped`);
          store.deleteEvent(seq);
          continue;
        }
        const delay = Math.min((waits.get(restaurantId)?.delay ?? 500) * 2, MAX_RETRY_MS);
        waits.set(restaurantId, { until: now() + delay, delay });
        log(`event ${event.type} not delivered (${status || "no answer"}), next try in ${delay / 1000}s`);
        return;
      }
    } finally {
      busy.delete(restaurantId);
    }
  }

  return {
    emit(event: WhatsappQrEvent): void {
      store.addEvent(event);
      void deliver(event.restaurantId);
    },
    flush: () => Promise.all(store.restaurantsWithEvents().map(deliver)),
  };
}

export type EventSender = ReturnType<typeof createEventSender>;
