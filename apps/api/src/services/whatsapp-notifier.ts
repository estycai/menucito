import {
  fillOrderMessage,
  planLimitsFor,
  resolveOrderMessage,
  unsentNoticeStatus,
  whatsappWindowOpen,
  type OrderDetail,
  type OrderMessageTargetStatus,
  type OrderStatus,
  type WhatsappNotification,
} from "@menucito/shared";
import type { OrderMessagesRepository } from "../repositories/order-messages";
import { createOrderMessagesRepository } from "../repositories/order-messages";
import type { OrdersRepository } from "../repositories/orders";
import { createOrdersRepository } from "../repositories/orders";
import { createRestaurantsRepository } from "../repositories/restaurants";
import type { WhatsappConnectionRow, WhatsappSessionRow } from "../db/schema";
import type { WhatsappSessionsRepository } from "../repositories/whatsapp-sessions";
import { createWhatsappSessionsRepository } from "../repositories/whatsapp-sessions";
import type { WhatsappRepository } from "../repositories/whatsapp";
import { createWhatsappRepository } from "../repositories/whatsapp";
import { CustomerOptedOutError, NotificationNotFoundError, OrderNotFoundError } from "./errors";
import { notificationsServiceFor, type NotificationsService } from "./notifications";
import { whatsappQrServiceFor, type WhatsappQrEnv, type WhatsappQrService } from "./whatsapp-qr";
import { decryptToken } from "../whatsapp/crypto";
import { isExpiredToken, whatsappErrorCode, whatsappErrorMessage } from "../whatsapp/errors";
import { createWhatsappClient, type WhatsappClient } from "../whatsapp/graph";

/**
 * Turns an order status change into at most one WhatsApp notice. Order of decisions (changes 17b and 29a):
 * plan, message of the transition (written or default), already notified, customer who opted out (`skipped`).
 * Then it goes out by itself only when WhatsApp is connected (by QR or Meta) with automatic notices on, the customer gave
 * permission and, through Meta, the 24-hour window is open; anything else is left as `pending_manual`, for a person to send with
 * "Avisar". It never sends a Meta template.
 */

const TARGET_STATUSES: ReadonlySet<string> = new Set(["preparing", "ready", "sent", "delivered", "cancelled"]);

function isTargetStatus(status: OrderStatus): status is OrderMessageTargetStatus {
  return TARGET_STATUSES.has(status);
}

/** What sends the notices of the local: a local uses one at a time. */
type Provider = { kind: "qr"; row: WhatsappSessionRow } | { kind: "meta"; row: WhatsappConnectionRow };

/** The customer allowed notices and, through Meta, wrote in the last 24 hours (its rule for free messages). */
function mayReceive(
  provider: Provider,
  customer: { whatsappOptInAt: number | null; waLastInboundAt: number | null },
  now: number,
): boolean {
  if (customer.whatsappOptInAt === null) return false;
  return provider.kind === "qr" || whatsappWindowOpen(customer.waLastInboundAt, now);
}

export interface WhatsappNotifierDependencies {
  repo: WhatsappRepository;
  qrSessions: Pick<WhatsappSessionsRepository, "find">;
  qr: Pick<WhatsappQrService, "send">;
  orders: OrdersRepository;
  orderMessages: OrderMessagesRepository;
  /** The bell: failed notices and lost connections. */
  bell: Pick<NotificationsService, "whatsappDisconnected" | "orderNoticeFailed" | "orderNoticeSettled">;
  client: WhatsappClient;
  tokenKey: string;
  /** Plan of the locale's account; automatic messages need the `customers` plan feature (spec 25). */
  planOf?: (restaurantId: string) => Promise<string | null>;
  now?: () => Date;
  generateId?: () => string;
}

export function createWhatsappNotifier({
  repo,
  qrSessions,
  qr,
  orders,
  orderMessages,
  bell,
  client,
  tokenKey,
  planOf,
  now = () => new Date(),
  generateId = () => crypto.randomUUID(),
}: WhatsappNotifierDependencies) {
  function messageFor(
    templates: Awaited<ReturnType<OrderMessagesRepository["list"]>>,
    order: OrderDetail,
    targetStatus: OrderMessageTargetStatus,
    restaurantName: string,
  ): string | null {
    const template = resolveOrderMessage(templates, order.fulfillment, targetStatus);
    if (!template) return null;
    return fillOrderMessage(template, {
      customerName: order.customerName,
      number: order.number,
      totalCents: order.totalCents,
      restaurantName,
    });
  }

  async function connectedProvider(restaurantId: string): Promise<Provider | null> {
    const [session, connection] = await Promise.all([qrSessions.find(restaurantId), repo.findConnection(restaurantId)]);
    if (session?.status === "connected") return { kind: "qr", row: session };
    if (connection?.status === "connected") return { kind: "meta", row: connection };
    return null;
  }

  /** Sends a notice already stored as `sending`. By QR it stays so until the server reports what happened. */
  async function sendText(
    restaurantId: string,
    notificationId: string,
    { id: orderId, customerPhone }: Pick<OrderDetail, "id" | "customerPhone">,
    targetStatus: OrderMessageTargetStatus,
    provider: Provider,
    body: string,
  ): Promise<void> {
    const at = now();
    if (provider.kind === "qr") {
      // Stored before sending, so the first report already finds its notice.
      const jobId = generateId();
      await repo.updateNotification(restaurantId, notificationId, { waMessageId: jobId, updatedAt: at });
      const queued = await qr.send(provider.row, { jobId, phone: customerPhone, body });
      if (!queued) {
        await repo.updateNotification(restaurantId, notificationId, {
          channel: "manual",
          status: "pending_manual",
          updatedAt: at,
        });
      }
      return;
    }
    const { phoneNumberId, accessTokenEnc } = provider.row;
    try {
      if (!accessTokenEnc) throw new Error("missing token");
      const token = await decryptToken(tokenKey, accessTokenEnc);
      const sent = await client.sendText(phoneNumberId, token, customerPhone, body);
      await repo.updateNotification(restaurantId, notificationId, {
        status: "sent",
        waMessageId: sent.messageId,
        errorCode: null,
        errorMessage: null,
        updatedAt: at,
      });
      await bell.orderNoticeSettled(restaurantId, orderId);
    } catch (error) {
      if (isExpiredToken(error)) {
        await repo.updateConnection(restaurantId, {
          status: "error",
          statusDetail: whatsappErrorMessage(error),
          updatedAt: at,
        });
        await bell.whatsappDisconnected(restaurantId);
      }
      await repo.updateNotification(restaurantId, notificationId, {
        status: "failed",
        errorCode: whatsappErrorCode(error),
        errorMessage: whatsappErrorMessage(error),
        updatedAt: at,
      });
      await bell.orderNoticeFailed(restaurantId, orderId, targetStatus);
    }
  }

  return {
    /** Runs after a successful status change; it never throws to the caller. */
    async onStatusChanged(restaurantId: string, order: OrderDetail, targetStatus: OrderStatus): Promise<void> {
      if (!isTargetStatus(targetStatus)) return;

      try {
        // The order moved on: the failed notice of its previous status is no longer offered.
        await bell.orderNoticeSettled(restaurantId, order.id);
        // A downgraded plan keeps the connection saved but has no notices until it includes WhatsApp again.
        if (planOf && !planLimitsFor((await planOf(restaurantId)) ?? "").customers) return;

        const context = await repo.noticeContext(restaurantId, order.id);
        if (!context || !order.customerPhone) return;

        const templates = await orderMessages.list(restaurantId);
        const body = messageFor(templates, order, targetStatus, context.restaurantName);
        if (!body) return;

        if (await repo.findNotification(restaurantId, order.id, targetStatus)) return;

        const at = now();
        const id = generateId();
        if (context.whatsappOptOut) {
          await repo.insertNotification(
            id,
            restaurantId,
            order.id,
            { targetStatus, channel: "text", status: "skipped", body },
            at,
          );
          return;
        }

        const provider = await connectedProvider(restaurantId);
        if (!provider?.row.autoSend || !mayReceive(provider, context, at.getTime())) {
          await repo.insertNotification(
            id,
            restaurantId,
            order.id,
            { targetStatus, channel: "manual", status: "pending_manual", body },
            at,
          );
          return;
        }

        const inserted = await repo.insertNotification(
          id,
          restaurantId,
          order.id,
          { targetStatus, channel: "text", status: "sending", body },
          at,
        );
        if (inserted) {
          await sendText(restaurantId, id, order, targetStatus, provider, body);
        }
      } catch (error) {
        // A notice never breaks the status change: log it and leave the order as it is.
        console.error("[whatsapp-notifier] status change", error instanceof Error ? error.message : String(error));
      }
    },

    async list(restaurantId: string, orderId: string): Promise<WhatsappNotification[]> {
      if (!(await orders.findDetail(restaurantId, orderId))) throw new OrderNotFoundError();
      return repo.listNotifications(restaurantId, orderId);
    },

    /** "Reintentar": re-decides the channel and sends again. It ignores the auto-send switch. */
    async retry(restaurantId: string, orderId: string, notificationId: string): Promise<WhatsappNotification> {
      const order = await orders.findDetail(restaurantId, orderId);
      if (!order) throw new OrderNotFoundError();
      const notification = await repo.findNotificationById(restaurantId, orderId, notificationId);
      if (!notification) throw new NotificationNotFoundError();

      const at = now();
      const context = await repo.noticeContext(restaurantId, orderId);
      const templates = context ? await orderMessages.list(restaurantId) : [];
      const body = context ? messageFor(templates, order, notification.targetStatus, context.restaurantName) : null;

      if (!body || context?.whatsappOptOut) {
        await repo.updateNotification(restaurantId, notificationId, {
          status: "skipped",
          errorCode: null,
          errorMessage: null,
          updatedAt: at,
        });
        await bell.orderNoticeSettled(restaurantId, orderId);
        return (await repo.findNotificationById(restaurantId, orderId, notificationId))!;
      }

      const provider = await connectedProvider(restaurantId);
      if (!provider || (provider.kind === "meta" && !provider.row.accessTokenEnc)) {
        await repo.updateNotification(restaurantId, notificationId, {
          status: "failed",
          body,
          errorCode: "NOT_CONNECTED",
          errorMessage: "WhatsApp no está conectado",
          updatedAt: at,
        });
        return (await repo.findNotificationById(restaurantId, orderId, notificationId))!;
      }

      if (!context || !mayReceive(provider, context, at.getTime())) {
        await repo.updateNotification(restaurantId, notificationId, {
          channel: "manual",
          status: "pending_manual",
          body,
          errorCode: null,
          errorMessage: null,
          waMessageId: null,
          updatedAt: at,
        });
        await bell.orderNoticeSettled(restaurantId, orderId);
        return (await repo.findNotificationById(restaurantId, orderId, notificationId))!;
      }

      await repo.updateNotification(restaurantId, notificationId, {
        channel: "text",
        status: "sending",
        body,
        errorCode: null,
        errorMessage: null,
        waMessageId: null,
        updatedAt: at,
      });
      await sendText(
        restaurantId,
        notificationId,
        order,
        notification.targetStatus,
        provider,
        body,
      );
      return (await repo.findNotificationById(restaurantId, orderId, notificationId))!;
    },

    /**
     * "Avisar" opened WhatsApp with the text of the current status. Only the time is stored: nobody knows
     * whether the person pressed send, so the notice stays pending and can be opened again.
     */
    async markOpened(restaurantId: string, orderId: string): Promise<WhatsappNotification> {
      const order = await orders.findDetail(restaurantId, orderId);
      if (!order) throw new OrderNotFoundError();
      const notification = isTargetStatus(order.status)
        ? await repo.findNotification(restaurantId, orderId, order.status)
        : null;
      if (!notification || !unsentNoticeStatus(notification.status, notification.updatedAt, now().getTime())) {
        throw new NotificationNotFoundError();
      }
      if ((await repo.noticeContext(restaurantId, orderId))?.whatsappOptOut) throw new CustomerOptedOutError();
      const at = now();
      await repo.updateNotification(restaurantId, notification.id, { openedAt: at, updatedAt: at });
      await bell.orderNoticeSettled(restaurantId, orderId);
      return { ...notification, openedAt: at.getTime(), updatedAt: at.getTime() };
    },
  };
}

export type WhatsappNotifier = ReturnType<typeof createWhatsappNotifier>;

export function whatsappNotifierFor(
  env: WhatsappQrEnv,
): WhatsappNotifier {
  return createWhatsappNotifier({
    repo: createWhatsappRepository(env.DB),
    qrSessions: createWhatsappSessionsRepository(env.DB),
    qr: whatsappQrServiceFor(env),
    orders: createOrdersRepository(env.DB),
    orderMessages: createOrderMessagesRepository(env.DB),
    bell: notificationsServiceFor(env.DB),
    client: env.WHATSAPP_CLIENT ?? createWhatsappClient(env),
    tokenKey: env.WHATSAPP_TOKEN_KEY ?? "",
    planOf: async (restaurantId) => (await createRestaurantsRepository(env.DB).findById(restaurantId))?.plan ?? null,
  });
}
