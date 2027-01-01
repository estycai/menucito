import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, notExists, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  ACTIVE_ORDER_STATUSES,
  WHATSAPP_WINDOW_MS,
  unsentNoticeStatus,
  type AddressLabel,
  type CourierDelivery,
  type CourierOption,
  type CourierSummaryRow,
  type CourierSummaryStatus,
  type Fulfillment,
  type OrderCourier,
  type OrderDateField,
  type OrderDeliveryLocation,
  type OrderDetail,
  type OrderItem,
  type OrderItemOption,
  type OrderSource,
  type OrderStatus,
  type OrderStatusFilter,
  type OrderSummary,
  type PaymentMethod,
  type PaymentStatus,
  paymentBreakdown,
} from "@menucito/shared";
import {
  cashMovements,
  customerAddresses,
  customers,
  orderItems,
  orderNotifications,
  orders,
  promoCodes,
  restaurantMembers,
  restaurants,
  type NewCashMovementRow,
  type OrderDbRow,
  type OrderItemDbRow,
} from "../db/schema";
import { translatingUniqueViolations } from "./errors";

/** D1 caps bound parameters per statement at 100; keep `IN (...)` lists below it. */
const ITEMS_QUERY_CHUNK = 90;

/** Raised when the atomic D1 batch guard aborts an order insert because a coupon hit its usage cap concurrently. */
export class CouponLimitRaceError extends Error {
  constructor() {
    super("Coupon limit exceeded concurrently");
  }
}

/** Geocoded address of a delivery priced by zones, and the zone that priced it. */
export interface InsertOrderDelivery {
  /** Id of the `customer_addresses` row, used only if the customer never used this address before. */
  addressId: string;
  lat: number;
  lng: number;
  placeId: string | null;
  formattedAddress: string;
  locality: string | null;
  unit: string | null;
  betweenStreets: string | null;
  label: AddressLabel | null;
  zoneId: string;
  zoneName: string;
  distanceM: number;
}

export interface InsertOrderData {
  orderId: string;
  restaurantId: string;
  clientToken: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  deliveryAddress: string | null;
  /** Set for delivery orders of stores in `zones` mode; the address is also saved for the customer. */
  delivery: InsertOrderDelivery | null;
  /** True when a manual address fallback was used after hitting the daily Places limit. */
  deliveryFeePending?: boolean;
  /** Door details of a manual address (no coordinates, so not stored in `customer_addresses`). */
  manualDeliveryDetails?: {
    unit: string | null;
    betweenStreets: string | null;
    label: AddressLabel | null;
  } | null;
  fulfillment: Fulfillment;
  paymentMethod: PaymentMethod;
  /** `web` for the public menu; `local` or `whatsapp` for the orders loaded by an employee. */
  source: OrderSource;
  /** The customer accepted WhatsApp notices with this order (change 17a). */
  whatsappOptIn: boolean;
  /** `web` or `manual`; ignored when `whatsappOptIn` is false. */
  whatsappOptInSource: "web" | "manual";
  /** Comment of the whole order; `null` when there is none. */
  notes: string | null;
  /** Cash part of a `split` order; `null` otherwise. */
  splitCashCents: number | null;
  /** "¿Con cuánto abonás?"; `null` when the diner left it empty. */
  cashTenderedCents: number | null;
  subtotalCents: number;
  shippingCents: number;
  discountCents?: number;
  promoCodeId?: string | null;
  couponCode?: string | null;
  /** Atomic D1 batch guard: aborts insert if global or per-phone coupon usage hit its cap concurrently. */
  couponGuard?: {
    promoCodeId: string;
    maxUses: number | null;
    customerPhone: string;
    customerMaxUses: number | null;
  } | null;
  tipCents: number;
  totalCents: number;
  createdAt: Date;
  items: {
    id: string;
    productId: string | null;
    variantId: string | null;
    position: number;
    name: string;
    unitPriceCents: number;
    quantity: number;
    optionsJson: string | null;
    notes: string | null;
  }[];
}

export interface ListOrdersFilter {
  limit?: number;
  before?: number; // order number cursor
  status?: OrderStatusFilter;
  fulfillment?: Fulfillment;
  paymentMethod?: PaymentMethod;
  paymentStatus?: PaymentStatus;
  /** Orders that entered this cash session (the "N ventas" link of Cajas). */
  cashSessionId?: string;
  /** `true` for orders entered with "Ingresar a la caja", `false` for the ones still out. */
  settled?: boolean;
  fromMs?: number;
  toMs?: number;
  /** Column `fromMs`/`toMs` apply to; `created` when absent. */
  dateField?: OrderDateField;
}

/** What editing the products of an order writes (change 22). */
export interface ReplaceOrderItemsData {
  /** `updated_at` the edit was computed from; the write is refused if it changed. */
  expectedUpdatedAt: number;
  updatedAt: Date;
  items: InsertOrderData["items"];
  subtotalCents: number;
  shippingCents: number;
  discountCents: number;
  promoCodeId: string | null;
  couponCode: string | null;
  deliveryFeePending: boolean;
  totalCents: number;
  splitCashCents: number | null;
  cashTenderedCents: number | null;
  /** Split order paid into the open session: its automatic incomes are replaced by these. */
  splitIncomes: { sessionId: string; rows: NewCashMovementRow[] } | null;
}

/** Message of the error the guard statement raises when the order changed or is no longer editable. */
const EDIT_GUARD_FAILED = "malformed JSON";

export interface OrdersRepository {
  /**
   * Inserts the customer (deduplicated by phone), the order and its items in one batch; a geocoded
   * delivery address is also saved (or refreshed) among the customer's addresses. Throws
   * `UniqueViolationError` whose `columns` include `client_token` (token already used) or `number`
   * (a concurrent order took the number).
   */
  insertOrder(data: InsertOrderData): Promise<OrderDetail>;
  findByToken(restaurantId: string, clientToken: string): Promise<OrderDetail | null>;
  findDetail(restaurantId: string, orderId: string): Promise<OrderDetail | null>;
  countRecentByPhone(restaurantId: string, phone: string, since: Date): Promise<number>;
  /** Online (`source = 'web'`) orders not cancelled created since `since`: the monthly cap of spec 25. */
  countOnlineSince(restaurantId: string, since: Date): Promise<number>;
  list(restaurantId: string, filter: ListOrdersFilter): Promise<{ orders: OrderSummary[]; nextBefore: number | null }>;
  /** Newest first, at most `limit` orders with their items. */
  listForExport(restaurantId: string, filter: ListOrdersFilter, limit: number): Promise<OrderDetail[]>;
  updateStatusIf(
    restaurantId: string,
    orderId: string,
    fromStatus: OrderStatus,
    toStatus: OrderStatus,
    updatedAt: Date,
  ): Promise<OrderDetail | null>;
  updatePaymentStatus(
    restaurantId: string,
    orderId: string,
    paymentStatus: PaymentStatus,
    updatedAt: Date,
  ): Promise<OrderDetail | null>;
  /**
   * Changes the payment method, split and tendered amount of an order still in `fromStatus` and not
   * paid. `null` when it changed meanwhile (paid, cancelled or another status).
   */
  updatePaymentMethodIf(
    restaurantId: string,
    orderId: string,
    fromStatus: OrderStatus,
    data: Pick<InsertOrderData, "paymentMethod" | "splitCashCents" | "cashTenderedCents" | "tipCents" | "totalCents">,
    updatedAt: Date,
  ): Promise<OrderDetail | null>;
  /**
   * Replaces the items and money of an order still `new`, `preparing` or `ready`, not settled and with
   * the expected `updated_at`, in one atomic batch (and the split incomes, when given). `false` when the
   * order changed meanwhile: nothing is written.
   */
  replaceItems(restaurantId: string, orderId: string, data: ReplaceOrderItemsData): Promise<boolean>;
  /**
   * Assigns `courierMemberId` to a delivery order that is `ready` or `sent`. From `ready` it also
   * becomes `sent` and stamps `sent_at`; from `sent` the timestamp is kept. `null` when the order was
   * not in `fromStatus` anymore (a simultaneous change won).
   */
  assignCourierIf(
    restaurantId: string,
    orderId: string,
    courierMemberId: string,
    fromStatus: "ready" | "sent",
    at: Date,
  ): Promise<OrderDetail | null>;
  /**
   * Passes an order from `fromStatus` to `delivered`, stamps `delivered_at` and, when `markPaid`, marks
   * it paid (cash and split orders). With `courierMemberId`, only that courier's orders match (the
   * courier's own delivery).
   */
  markDeliveredIf(
    restaurantId: string,
    orderId: string,
    fromStatus: OrderStatus,
    options: { courierMemberId?: string; markPaid: boolean },
    at: Date,
  ): Promise<OrderDetail | null>;
  /** The orders a courier has on the way (`sent`), oldest first. */
  listForCourier(restaurantId: string, courierMemberId: string): Promise<CourierDelivery[]>;
  /**
   * Orders in `[fromMs, toMs)` grouped by courier, with their shipping and tips: delivered ones by
   * `delivered_at`, on-the-way ones by `sent_at`, as `status` asks. The "Sin repartidor" row comes as
   * `memberId: null`; cancelled orders never count.
   */
  courierSummary(
    restaurantId: string,
    fromMs: number,
    toMs: number,
    courierMemberId?: string,
    status?: CourierSummaryStatus,
  ): Promise<CourierSummaryRow[]>;
  /** How many orders across any locale, in any status, are assigned to a member (deleting it would lose history). */
  countByCourier(courierMemberId: string): Promise<number>;
  /** Active couriers of the local, by name, with how many orders they have `sent` right now. */
  listCouriers(restaurantId: string): Promise<CourierOption[]>;
  /** All-time totals of the local: orders not cancelled, and customers (one per phone). */
  lifetimeTotals(restaurantId: string): Promise<{ orders: number; customers: number }>;
}

export function createOrdersRepository(d1: D1Database): OrdersRepository {
  const db = drizzle(d1);

  function toOrderItem(row: OrderItemDbRow): OrderItem {
    let options: OrderItemOption[] | null = null;
    if (row.optionsJson) {
      try {
        options = JSON.parse(row.optionsJson) as OrderItemOption[];
      } catch {
        options = null;
      }
    }
    return {
      id: row.id,
      orderId: row.orderId,
      productId: row.productId,
      variantId: row.variantId,
      position: row.position,
      name: row.name,
      unitPriceCents: row.unitPriceCents,
      quantity: row.quantity,
      options,
      notes: row.notes,
    };
  }

  function toDeliveryLocation(row: OrderDbRow): OrderDeliveryLocation | null {
    if (row.deliveryLat === null || row.deliveryLng === null) return null;
    return {
      lat: row.deliveryLat,
      lng: row.deliveryLng,
      placeId: row.deliveryPlaceId,
      unit: row.deliveryUnit,
      betweenStreets: row.deliveryBetweenStreets,
      label: row.deliveryLabel as AddressLabel | null,
      zoneName: row.deliveryZoneName,
      distanceM: row.deliveryDistanceM,
    };
  }

  function toOrderDetail(orderRow: OrderDbRow, itemRows: OrderItemDbRow[], courier: OrderCourier | null): OrderDetail {
    const payment = {
      totalCents: orderRow.totalCents,
      paymentMethod: orderRow.paymentMethod as PaymentMethod,
      splitCashCents: orderRow.splitCashCents,
      cashTenderedCents: orderRow.cashTenderedCents,
    };
    return {
      id: orderRow.id,
      number: orderRow.number,
      status: orderRow.status as OrderStatus,
      paymentStatus: orderRow.paymentStatus as PaymentStatus,
      fulfillment: orderRow.fulfillment as Fulfillment,
      paymentMethod: payment.paymentMethod,
      source: orderRow.source as OrderSource,
      splitCashCents: payment.splitCashCents,
      cashTenderedCents: payment.cashTenderedCents,
      paymentBreakdown: paymentBreakdown(payment),
      customerName: orderRow.customerName,
      customerPhone: orderRow.customerPhone,
      deliveryAddress: orderRow.deliveryAddress,
      deliveryLocation: toDeliveryLocation(orderRow),
      deliveryFeePending: Boolean(orderRow.deliveryFeePending),
      notes: orderRow.notes,
      subtotalCents: orderRow.subtotalCents,
      shippingCents: orderRow.shippingCents,
      discountCents: orderRow.discountCents,
      couponCode: orderRow.couponCode,
      promoCodeId: orderRow.promoCodeId,
      tipCents: orderRow.tipCents,
      totalCents: orderRow.totalCents,
      items: itemRows.map(toOrderItem),
      createdAt: orderRow.createdAt.getTime(),
      updatedAt: orderRow.updatedAt.getTime(),
      courier,
      sentAt: orderRow.sentAt?.getTime() ?? null,
      deliveredAt: orderRow.deliveredAt?.getTime() ?? null,
      paidAt: orderRow.paidAt?.getTime() ?? null,
      cashSessionId: orderRow.cashSessionId,
      settledAt: orderRow.settledAt?.getTime() ?? null,
    };
  }

  /** The courier a member id points to, or `null` (takeaway, not sent yet, older orders). */
  async function courierOf(memberId: string | null): Promise<OrderCourier | null> {
    if (!memberId) return null;
    const row = await db
      .select({ firstName: restaurantMembers.firstName, lastName: restaurantMembers.lastName })
      .from(restaurantMembers)
      .where(eq(restaurantMembers.id, memberId))
      .get();
    return row ? { memberId, firstName: row.firstName, lastName: row.lastName } : null;
  }

  /** Couriers of many orders in a few queries, chunked like the items. */
  async function couriersById(memberIds: string[]): Promise<Map<string, OrderCourier>> {
    const byId = new Map<string, OrderCourier>();
    for (let start = 0; start < memberIds.length; start += ITEMS_QUERY_CHUNK) {
      const chunk = memberIds.slice(start, start + ITEMS_QUERY_CHUNK);
      if (chunk.length === 0) continue;
      const rows = await db
        .select({ id: restaurantMembers.id, firstName: restaurantMembers.firstName, lastName: restaurantMembers.lastName })
        .from(restaurantMembers)
        .where(inArray(restaurantMembers.id, chunk))
        .all();
      for (const row of rows) byId.set(row.id, { memberId: row.id, firstName: row.firstName, lastName: row.lastName });
    }
    return byId;
  }

  function toCourierDelivery(row: OrderDbRow): CourierDelivery {
    const payment = {
      totalCents: row.totalCents,
      paymentMethod: row.paymentMethod as PaymentMethod,
      splitCashCents: row.splitCashCents,
      cashTenderedCents: row.cashTenderedCents,
    };
    return {
      id: row.id,
      number: row.number,
      customerName: row.customerName,
      customerPhone: row.customerPhone,
      deliveryAddress: row.deliveryAddress,
      deliveryLocation: toDeliveryLocation(row),
      notes: row.notes,
      paymentMethod: payment.paymentMethod,
      splitCashCents: payment.splitCashCents,
      cashTenderedCents: payment.cashTenderedCents,
      paymentBreakdown: paymentBreakdown(payment),
      totalCents: row.totalCents,
      shippingCents: row.shippingCents,
      tipCents: row.tipCents,
      sentAt: row.sentAt?.getTime() ?? null,
    };
  }

  async function getOrderDetail(orderRow: OrderDbRow): Promise<OrderDetail> {
    const [itemRows, courier] = await Promise.all([
      db
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, orderRow.id))
        .orderBy(orderItems.position)
        .all(),
      courierOf(orderRow.courierMemberId),
    ]);
    return toOrderDetail(orderRow, itemRows, courier);
  }

  async function findDetail(restaurantId: string, orderId: string): Promise<OrderDetail | null> {
    const row = await db
      .select()
      .from(orders)
      .where(and(eq(orders.restaurantId, restaurantId), eq(orders.id, orderId)))
      .get();

    return row ? getOrderDetail(row) : null;
  }

  /** Items of many orders in a few queries, chunked to stay under D1's bound-parameter limit. */
  async function itemsByOrderId(orderIds: string[]): Promise<Map<string, OrderItemDbRow[]>> {
    const byOrder = new Map<string, OrderItemDbRow[]>();
    for (let start = 0; start < orderIds.length; start += ITEMS_QUERY_CHUNK) {
      const chunk = orderIds.slice(start, start + ITEMS_QUERY_CHUNK);
      const rows = await db
        .select()
        .from(orderItems)
        .where(inArray(orderItems.orderId, chunk))
        .orderBy(orderItems.orderId, orderItems.position)
        .all();
      for (const row of rows) {
        const list = byOrder.get(row.orderId) ?? [];
        list.push(row);
        byOrder.set(row.orderId, list);
      }
    }
    return byOrder;
  }

  function buildFilterConditions(restaurantId: string, filter: ListOrdersFilter) {
    const conditions = [eq(orders.restaurantId, restaurantId)];

    if (filter.before !== undefined) {
      conditions.push(lt(orders.number, filter.before));
    }

    if (filter.status !== undefined) {
      if (filter.status === "active") {
        conditions.push(inArray(orders.status, [...ACTIVE_ORDER_STATUSES]));
      } else {
        conditions.push(eq(orders.status, filter.status));
      }
    }

    if (filter.fulfillment !== undefined) {
      conditions.push(eq(orders.fulfillment, filter.fulfillment));
    }

    if (filter.paymentMethod !== undefined) {
      conditions.push(eq(orders.paymentMethod, filter.paymentMethod));
    }

    if (filter.paymentStatus !== undefined) {
      conditions.push(eq(orders.paymentStatus, filter.paymentStatus));
    }

    if (filter.cashSessionId !== undefined) {
      conditions.push(eq(orders.cashSessionId, filter.cashSessionId));
    }

    if (filter.settled !== undefined) {
      conditions.push(filter.settled ? isNotNull(orders.settledAt) : isNull(orders.settledAt));
    }

    const dateColumn =
      filter.dateField === "updated" ? orders.updatedAt : filter.dateField === "delivered" ? orders.deliveredAt : orders.createdAt;

    if (filter.fromMs !== undefined) {
      conditions.push(gte(dateColumn, new Date(filter.fromMs)));
    }

    if (filter.toMs !== undefined) {
      conditions.push(lt(dateColumn, new Date(filter.toMs)));
    }

    return and(...conditions);
  }

  /**
   * Upsert of the address among the customer's: the same place (or, without a place id, the same text
   * and unit) is refreshed, anything else is added. `customer_addresses` has no unique key to upsert
   * on, so it is an UPDATE plus an INSERT ... SELECT guarded by NOT EXISTS, both inside the order's
   * batch (one transaction). The customer is found like the order finds it, by restaurant and phone.
   */
  function saveCustomerAddress(data: InsertOrderData, address: InsertOrderDelivery) {
    const customerId = sql<string>`(SELECT id FROM customers WHERE restaurant_id = ${data.restaurantId} AND phone = ${data.customerPhone})`;
    const sameAddress = address.placeId
      ? eq(customerAddresses.placeId, address.placeId)
      : and(eq(customerAddresses.formattedAddress, address.formattedAddress), sql`${customerAddresses.unit} IS ${address.unit}`);
    const usedAt = data.createdAt;
    const fields = {
      formattedAddress: address.formattedAddress,
      locality: address.locality,
      lat: address.lat,
      lng: address.lng,
      placeId: address.placeId,
      betweenStreets: address.betweenStreets,
      unit: address.unit,
    };

    return [
      db
        .update(customerAddresses)
        // An address used again without a label keeps the one it had.
        .set({ ...fields, label: sql`COALESCE(${address.label}, ${customerAddresses.label})`, lastUsedAt: usedAt })
        .where(and(eq(customerAddresses.customerId, customerId), sameAddress)),
      db
        .insert(customerAddresses)
        .select(
          db
            .select({
              id: sql<string>`${address.addressId}`.as("id"),
              restaurantId: customers.restaurantId,
              customerId: customers.id,
              label: sql<string | null>`${address.label}`.as("label"),
              formattedAddress: sql<string>`${address.formattedAddress}`.as("formatted_address"),
              locality: sql<string | null>`${address.locality}`.as("locality"),
              lat: sql<number>`${address.lat}`.as("lat"),
              lng: sql<number>`${address.lng}`.as("lng"),
              placeId: sql<string | null>`${address.placeId}`.as("place_id"),
              betweenStreets: sql<string | null>`${address.betweenStreets}`.as("between_streets"),
              unit: sql<string | null>`${address.unit}`.as("unit"),
              createdAt: sql<Date>`${usedAt.getTime()}`.as("created_at"),
              lastUsedAt: sql<Date>`${usedAt.getTime()}`.as("last_used_at"),
            })
            .from(customers)
            .where(
              and(
                eq(customers.restaurantId, data.restaurantId),
                eq(customers.phone, data.customerPhone),
                notExists(
                  db
                    .select({ one: sql`1` })
                    .from(customerAddresses)
                    .where(and(eq(customerAddresses.customerId, customers.id), sameAddress)),
                ),
              ),
            ),
        ),
    ];
  }

  return {
    async insertOrder(data) {
      type BatchStatement = Parameters<typeof db.batch>[0][number];
      const batchStatements: BatchStatement[] = [];

      // Atomic coupon usage guard: aborts the batch via malformed JSON if a concurrent order took the last use.
      if (data.couponGuard) {
        const g = data.couponGuard;
        if (g.maxUses !== null) {
          batchStatements.push(
            db
              .select({
                guard: sql`json(CASE WHEN (SELECT count(*) FROM orders WHERE promo_code_id = ${g.promoCodeId} AND status != 'cancelled') < ${g.maxUses} THEN '1' ELSE 'coupon_limit_exceeded' END)`,
              })
              .from(promoCodes)
              .where(eq(promoCodes.id, g.promoCodeId)),
          );
        }
        if (g.customerMaxUses !== null) {
          batchStatements.push(
            db
              .select({
                guard: sql`json(CASE WHEN (SELECT count(*) FROM orders WHERE promo_code_id = ${g.promoCodeId} AND customer_phone = ${g.customerPhone} AND status != 'cancelled') < ${g.customerMaxUses} THEN '1' ELSE 'coupon_customer_limit_exceeded' END)`,
              })
              .from(promoCodes)
              .where(eq(promoCodes.id, g.promoCodeId)),
          );
        }
      }

      batchStatements.push(
        db
          .insert(customers)
          .values({
            id: data.customerId,
            restaurantId: data.restaurantId,
            name: data.customerName,
            phone: data.customerPhone,
            // Addresses live in `customer_addresses`; the text column is only the import fallback.
            firstOrderAt: data.createdAt,
            createdAt: data.createdAt,
            updatedAt: data.createdAt,
            whatsappOptInAt: data.whatsappOptIn ? data.createdAt : null,
            whatsappOptInSource: data.whatsappOptIn ? data.whatsappOptInSource : null,
          })
          .onConflictDoUpdate({
            target: [customers.restaurantId, customers.phone],
            set: {
              // The last name wins (change 17a). A missing permission never removes an older one.
              name: data.customerName,
              updatedAt: data.createdAt,
              ...(data.whatsappOptIn
                ? { whatsappOptInAt: data.createdAt, whatsappOptInSource: data.whatsappOptInSource }
                : {}),
            },
          }),
        db.insert(orders).values({
          id: data.orderId,
          restaurantId: data.restaurantId,
          customerId: sql`(SELECT id FROM customers WHERE restaurant_id = ${data.restaurantId} AND phone = ${data.customerPhone})`,
          number: sql`(SELECT COALESCE(MAX(number), 0) + 1 FROM orders WHERE restaurant_id = ${data.restaurantId})`,
          clientToken: data.clientToken,
          status: "new",
          paymentStatus: "pending",
          fulfillment: data.fulfillment,
          paymentMethod: data.paymentMethod,
          source: data.source,
          splitCashCents: data.splitCashCents,
          cashTenderedCents: data.cashTenderedCents,
          customerName: data.customerName,
          customerPhone: data.customerPhone,
          deliveryAddress: data.deliveryAddress,
          notes: data.notes,
          deliveryLat: data.delivery?.lat ?? null,
          deliveryLng: data.delivery?.lng ?? null,
          deliveryPlaceId: data.delivery?.placeId ?? null,
          deliveryUnit: data.delivery?.unit ?? data.manualDeliveryDetails?.unit ?? null,
          deliveryBetweenStreets: data.delivery?.betweenStreets ?? data.manualDeliveryDetails?.betweenStreets ?? null,
          deliveryLabel: data.delivery?.label ?? data.manualDeliveryDetails?.label ?? null,
          deliveryZoneId: data.delivery?.zoneId ?? null,
          deliveryZoneName: data.delivery?.zoneName ?? null,
          deliveryDistanceM: data.delivery?.distanceM ?? null,
          deliveryFeePending: data.deliveryFeePending ?? false,
          subtotalCents: data.subtotalCents,
          shippingCents: data.shippingCents,
          discountCents: data.discountCents ?? 0,
          promoCodeId: data.promoCodeId ?? null,
          couponCode: data.couponCode ?? null,
          tipCents: data.tipCents,
          totalCents: data.totalCents,
          createdAt: data.createdAt,
          updatedAt: data.createdAt,
        }),
      );

      for (const item of data.items) {
        batchStatements.push(
          db.insert(orderItems).values({
            id: item.id,
            orderId: data.orderId,
            productId: item.productId,
            variantId: item.variantId,
            position: item.position,
            name: item.name,
            unitPriceCents: item.unitPriceCents,
            quantity: item.quantity,
            optionsJson: item.optionsJson,
            notes: item.notes,
          }),
        );
      }

      if (data.delivery) batchStatements.push(...saveCustomerAddress(data, data.delivery));

      try {
        await translatingUniqueViolations(() =>
          db.batch(batchStatements as [BatchStatement, ...BatchStatement[]]),
        );
      } catch (error) {
        if (data.couponGuard) {
          const text = `${String(error)} ${error instanceof Error ? String(error.cause ?? "") : ""}`;
          if (text.includes(EDIT_GUARD_FAILED)) {
            throw new CouponLimitRaceError();
          }
        }
        throw error;
      }

      const created = await findDetail(data.restaurantId, data.orderId);
      if (!created) throw new Error("Order disappeared right after insert");
      return created;
    },

    async findByToken(restaurantId, clientToken) {
      const row = await db
        .select()
        .from(orders)
        .where(and(eq(orders.restaurantId, restaurantId), eq(orders.clientToken, clientToken)))
        .get();

      if (!row) return null;
      return getOrderDetail(row);
    },

    findDetail,

    async countOnlineSince(restaurantId, since) {
      const res = await db
        .select({ count: sql<number>`count(*)` })
        .from(orders)
        .where(
          and(
            eq(orders.restaurantId, restaurantId),
            eq(orders.source, "web"),
            ne(orders.status, "cancelled"),
            gte(orders.createdAt, since),
          ),
        )
        .get();
      return res?.count ?? 0;
    },

    async countRecentByPhone(restaurantId, phone, since) {
      const res = await db
        .select({ count: sql<number>`count(*)` })
        .from(orders)
        .where(
          and(
            eq(orders.restaurantId, restaurantId),
            eq(orders.customerPhone, phone),
            gte(orders.createdAt, since),
          ),
        )
        .get();

      return Number(res?.count ?? 0);
    },

    async list(restaurantId, filter) {
      const limit = Math.min(100, Math.max(1, filter.limit ?? 50));
      const whereCondition = buildFilterConditions(restaurantId, filter);
      const windowStart = Date.now() - WHATSAPP_WINDOW_MS;

      const rows = await db
        .select({
          order: orders,
          itemCount: sql<number>`(SELECT count(*) FROM order_items WHERE order_items.order_id = orders.id)`,
          courierFirstName: restaurantMembers.firstName,
          courierLastName: restaurantMembers.lastName,
          noticeStatus: orderNotifications.status,
          noticeBody: orderNotifications.body,
          noticeOpenedAt: orderNotifications.openedAt,
          noticeUpdatedAt: orderNotifications.updatedAt,
          whatsappOptOut: customers.whatsappOptOut,
          whatsappOptIn: sql<number>`COALESCE((SELECT CASE
              WHEN c.whatsapp_opt_in_at IS NOT NULL AND c.whatsapp_opt_out = 0 THEN 1 ELSE 0 END
              FROM customers c WHERE c.id = orders.customer_id), 0)`,
          whatsappWindowOpen: sql<number>`COALESCE((SELECT CASE
              WHEN c.wa_last_inbound_at >= ${windowStart} THEN 1 ELSE 0 END
              FROM customers c WHERE c.id = orders.customer_id), 0)`,
        })
        .from(orders)
        .leftJoin(restaurantMembers, eq(restaurantMembers.id, orders.courierMemberId))
        .leftJoin(customers, eq(customers.id, orders.customerId))
        // Only the notice of the status the order is in (unique per order and status): older ones stop showing.
        .leftJoin(
          orderNotifications,
          and(eq(orderNotifications.orderId, orders.id), eq(orderNotifications.targetStatus, orders.status)),
        )
        .where(whereCondition)
        .orderBy(desc(orders.number))
        .limit(limit + 1)
        .all();

      const hasMore = rows.length > limit;
      const sliced = hasMore ? rows.slice(0, limit) : rows;

      const orderSummaries: OrderSummary[] = sliced.map(
        ({ order, itemCount, courierFirstName, courierLastName, whatsappOptIn, whatsappWindowOpen, ...notice }) => {
          const unsent =
            notice.noticeStatus && notice.noticeUpdatedAt && !notice.whatsappOptOut
              ? unsentNoticeStatus(notice.noticeStatus, notice.noticeUpdatedAt.getTime(), Date.now())
              : null;
          return {
            id: order.id,
            number: order.number,
            status: order.status as OrderStatus,
            paymentStatus: order.paymentStatus as PaymentStatus,
            fulfillment: order.fulfillment as Fulfillment,
            paymentMethod: order.paymentMethod as PaymentMethod,
            source: order.source as OrderSource,
            splitCashCents: order.splitCashCents,
            cashTenderedCents: order.cashTenderedCents,
            paymentBreakdown: paymentBreakdown({
              totalCents: order.totalCents,
              paymentMethod: order.paymentMethod as PaymentMethod,
              splitCashCents: order.splitCashCents,
              cashTenderedCents: order.cashTenderedCents,
            }),
            paidAt: order.paidAt?.getTime() ?? null,
            cashSessionId: order.cashSessionId,
            settledAt: order.settledAt?.getTime() ?? null,
            customerName: order.customerName,
            customerPhone: order.customerPhone,
            whatsappOptIn: Boolean(whatsappOptIn),
            whatsappWindowOpen: Boolean(whatsappWindowOpen),
            pendingNotice: unsent && {
              status: unsent,
              body: notice.noticeBody ?? "",
              openedAt: notice.noticeOpenedAt?.getTime() ?? null,
            },
            notes: order.notes,
            totalCents: order.totalCents,
            itemCount: Number(itemCount),
            createdAt: order.createdAt.getTime(),
            courier:
              order.courierMemberId && courierFirstName
                ? { memberId: order.courierMemberId, firstName: courierFirstName, lastName: courierLastName ?? "" }
                : null,
            deliveryLocation:
              order.deliveryLat === null || order.deliveryLng === null
                ? null
                : { lat: order.deliveryLat, lng: order.deliveryLng, zoneName: order.deliveryZoneName },
            deliveryFeePending: Boolean(order.deliveryFeePending),
          };
        },
      );

      const last = sliced[sliced.length - 1];
      const nextBefore = hasMore && last ? last.order.number : null;

      return { orders: orderSummaries, nextBefore };
    },

    async listForExport(restaurantId, filter, limit) {
      const whereCondition = buildFilterConditions(restaurantId, filter);
      const rows = await db
        .select()
        .from(orders)
        .where(whereCondition)
        .orderBy(desc(orders.number))
        .limit(limit)
        .all();

      const items = await itemsByOrderId(rows.map((row) => row.id));
      const courierIds = [
        ...new Set(rows.map((row) => row.courierMemberId).filter((id): id is string => id !== null)),
      ];
      const couriers = await couriersById(courierIds);
      return rows.map((row) =>
        toOrderDetail(row, items.get(row.id) ?? [], row.courierMemberId ? couriers.get(row.courierMemberId) ?? null : null),
      );
    },

    async updateStatusIf(restaurantId, orderId, fromStatus, toStatus, updatedAt) {
      const updated = await db
        .update(orders)
        .set({ status: toStatus, updatedAt })
        .where(and(eq(orders.restaurantId, restaurantId), eq(orders.id, orderId), eq(orders.status, fromStatus)))
        .returning({ id: orders.id })
        .get();

      return updated ? findDetail(restaurantId, orderId) : null;
    },

    async updatePaymentStatus(restaurantId, orderId, paymentStatus, updatedAt) {
      const updated = await db
        .update(orders)
        .set({ paymentStatus, updatedAt, ...(paymentStatus === "pending" ? { paidAt: null } : {}) })
        .where(and(eq(orders.restaurantId, restaurantId), eq(orders.id, orderId)))
        .returning({ id: orders.id })
        .get();

      return updated ? findDetail(restaurantId, orderId) : null;
    },

    async updatePaymentMethodIf(restaurantId, orderId, fromStatus, data, updatedAt) {
      const updated = await db
        .update(orders)
        .set({
          paymentMethod: data.paymentMethod,
          splitCashCents: data.splitCashCents,
          cashTenderedCents: data.cashTenderedCents,
          tipCents: data.tipCents,
          totalCents: data.totalCents,
          updatedAt,
        })
        .where(
          and(
            eq(orders.restaurantId, restaurantId),
            eq(orders.id, orderId),
            eq(orders.status, fromStatus),
            ne(orders.paymentStatus, "paid"),
          ),
        )
        .returning({ id: orders.id })
        .get();

      return updated ? findDetail(restaurantId, orderId) : null;
    },

    async replaceItems(restaurantId, orderId, data) {
      type BatchStatement = Parameters<typeof db.batch>[0][number];
      // D1 has no transactions but a batch is atomic: the guard raises an error (json() of an invalid
      // text) unless the order is still the one the edit was computed from, which rolls back the rest.
      const statements: BatchStatement[] = [
        db
          .select({
            guard: sql`json(CASE WHEN ${orders.updatedAt} = ${data.expectedUpdatedAt}
              AND ${orders.status} IN ('new', 'preparing', 'ready') AND ${orders.settledAt} IS NULL
              THEN '1' ELSE 'order changed' END)`,
          })
          .from(orders)
          .where(and(eq(orders.restaurantId, restaurantId), eq(orders.id, orderId))),
        db
          .update(orders)
          .set({
            subtotalCents: data.subtotalCents,
            shippingCents: data.shippingCents,
            discountCents: data.discountCents,
            promoCodeId: data.promoCodeId,
            couponCode: data.couponCode,
            deliveryFeePending: data.deliveryFeePending,
            totalCents: data.totalCents,
            splitCashCents: data.splitCashCents,
            cashTenderedCents: data.cashTenderedCents,
            updatedAt: data.updatedAt,
          })
          .where(and(eq(orders.restaurantId, restaurantId), eq(orders.id, orderId))),
        db.delete(orderItems).where(eq(orderItems.orderId, orderId)),
      ];
      for (const item of data.items) {
        statements.push(
          db.insert(orderItems).values({
            id: item.id,
            orderId,
            productId: item.productId,
            variantId: item.variantId,
            position: item.position,
            name: item.name,
            unitPriceCents: item.unitPriceCents,
            quantity: item.quantity,
            optionsJson: item.optionsJson,
            notes: item.notes,
          }),
        );
      }
      if (data.splitIncomes) {
        statements.push(
          db
            .delete(cashMovements)
            .where(
              and(
                eq(cashMovements.restaurantId, restaurantId),
                eq(cashMovements.sessionId, data.splitIncomes.sessionId),
                eq(cashMovements.orderId, orderId),
                eq(cashMovements.kind, "order_split_income"),
              ),
            ),
        );
        for (const row of data.splitIncomes.rows) statements.push(db.insert(cashMovements).values(row));
      }
      try {
        await db.batch(statements as [BatchStatement, ...BatchStatement[]]);
        return true;
      } catch (error) {
        const text = `${String(error)} ${error instanceof Error ? String(error.cause ?? "") : ""}`;
        if (text.includes(EDIT_GUARD_FAILED)) return false;
        throw error;
      }
    },

    async assignCourierIf(restaurantId, orderId, courierMemberId, fromStatus, at) {
      const updated = await db
        .update(orders)
        .set({
          courierMemberId,
          status: "sent",
          updatedAt: at,
          // From `sent` (a reassignment) the original `sent_at` is kept.
          ...(fromStatus === "ready" ? { sentAt: at } : {}),
        })
        .where(
          and(
            eq(orders.restaurantId, restaurantId),
            eq(orders.id, orderId),
            eq(orders.status, fromStatus),
            eq(orders.fulfillment, "delivery"),
          ),
        )
        .returning({ id: orders.id })
        .get();

      return updated ? findDetail(restaurantId, orderId) : null;
    },

    async markDeliveredIf(restaurantId, orderId, fromStatus, options, at) {
      const conditions = [
        eq(orders.restaurantId, restaurantId),
        eq(orders.id, orderId),
        eq(orders.status, fromStatus),
      ];
      if (options.courierMemberId !== undefined) {
        conditions.push(eq(orders.courierMemberId, options.courierMemberId));
      }

      const updated = await db
        .update(orders)
        .set({
          status: "delivered",
          deliveredAt: at,
          updatedAt: at,
          // A cash order collected at the door is paid, but it enters the cash only when someone
          // taps "Ingresar a la caja" (change 14b).
          ...(options.markPaid ? { paymentStatus: "paid", paidAt: at } : {}),
        })
        .where(and(...conditions))
        .returning({ id: orders.id })
        .get();

      return updated ? findDetail(restaurantId, orderId) : null;
    },

    async listForCourier(restaurantId, courierMemberId) {
      const rows = await db
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.restaurantId, restaurantId),
            eq(orders.courierMemberId, courierMemberId),
            eq(orders.status, "sent"),
          ),
        )
        .orderBy(asc(orders.sentAt), asc(orders.number))
        .all();

      return rows.map(toCourierDelivery);
    },

    async courierSummary(restaurantId, fromMs, toMs, courierMemberId, status = "delivered") {
      const from = new Date(fromMs);
      const to = new Date(toMs);
      const deliveredInRange = and(eq(orders.status, "delivered"), gte(orders.deliveredAt, from), lt(orders.deliveredAt, to));
      const sentInRange = and(eq(orders.status, "sent"), gte(orders.sentAt, from), lt(orders.sentAt, to));
      const statusCondition =
        status === "delivered" ? deliveredInRange : status === "sent" ? sentInRange : or(deliveredInRange, sentInRange);
      const conditions = [eq(orders.restaurantId, restaurantId), statusCondition!];
      if (courierMemberId !== undefined) conditions.push(eq(orders.courierMemberId, courierMemberId));

      const rows = await db
        .select({
          memberId: orders.courierMemberId,
          firstName: restaurantMembers.firstName,
          lastName: restaurantMembers.lastName,
          active: restaurantMembers.active,
          delivered: sql<number>`coalesce(sum(CASE WHEN ${orders.status} = 'delivered' THEN 1 ELSE 0 END), 0)`,
          inProgress: sql<number>`coalesce(sum(CASE WHEN ${orders.status} = 'sent' THEN 1 ELSE 0 END), 0)`,
          shippingCents: sql<number>`coalesce(sum(${orders.shippingCents}), 0)`,
          tipCents: sql<number>`coalesce(sum(${orders.tipCents}), 0)`,
        })
        .from(orders)
        .leftJoin(restaurantMembers, eq(restaurantMembers.id, orders.courierMemberId))
        .where(and(...conditions))
        .groupBy(orders.courierMemberId, restaurantMembers.firstName, restaurantMembers.lastName, restaurantMembers.active)
        // "Sin repartidor" (null name) goes last; the rest by lowercased name.
        .orderBy(
          sql`${restaurantMembers.firstName} IS NULL`,
          asc(sql`lower(${restaurantMembers.firstName})`),
          asc(sql`lower(${restaurantMembers.lastName})`),
        )
        .all();

      return rows.map((row) => ({
        memberId: row.memberId,
        firstName: row.firstName,
        lastName: row.lastName,
        active: row.active,
        delivered: Number(row.delivered),
        inProgress: Number(row.inProgress),
        shippingCents: Number(row.shippingCents),
        tipCents: Number(row.tipCents),
      }));
    },

    async countByCourier(courierMemberId) {
      const res = await db
        .select({ count: sql<number>`count(*)` })
        .from(orders)
        .where(eq(orders.courierMemberId, courierMemberId))
        .get();
      return Number(res?.count ?? 0);
    },

    async lifetimeTotals(restaurantId) {
      const [orderRow, customerRow] = await Promise.all([
        db
          .select({ count: sql<number>`count(*)` })
          .from(orders)
          .where(and(eq(orders.restaurantId, restaurantId), ne(orders.status, "cancelled")))
          .get(),
        db.select({ count: sql<number>`count(*)` }).from(customers).where(eq(customers.restaurantId, restaurantId)).get(),
      ]);
      return { orders: Number(orderRow?.count ?? 0), customers: Number(customerRow?.count ?? 0) };
    },

    async listCouriers(restaurantId) {
      const rows = await db
        .select({
          memberId: restaurantMembers.id,
          firstName: restaurantMembers.firstName,
          lastName: restaurantMembers.lastName,
        })
        .from(restaurantMembers)
        .innerJoin(restaurants, and(eq(restaurants.id, restaurantId), eq(restaurants.accountId, restaurantMembers.accountId)))
        .where(
          and(
            eq(restaurantMembers.active, true),
            eq(restaurantMembers.isCourier, true),
            or(
              eq(restaurantMembers.allLocales, true),
              sql`EXISTS (SELECT 1 FROM member_restaurants mr WHERE mr.member_id = ${restaurantMembers.id} AND mr.restaurant_id = ${restaurantId})`,
            ),
          ),
        )
        .orderBy(
          asc(sql`lower(${restaurantMembers.firstName})`),
          asc(sql`lower(${restaurantMembers.lastName})`),
          asc(restaurantMembers.id),
        )
        .all();

      const inProgress = new Map<string, number>();
      const memberIds = rows.map((row) => row.memberId);
      for (let start = 0; start < memberIds.length; start += ITEMS_QUERY_CHUNK) {
        const chunk = memberIds.slice(start, start + ITEMS_QUERY_CHUNK);
        if (chunk.length === 0) continue;
        const counts = await db
          .select({ courierMemberId: orders.courierMemberId, count: sql<number>`count(*)` })
          .from(orders)
          .where(
            and(
              eq(orders.restaurantId, restaurantId),
              eq(orders.status, "sent"),
              inArray(orders.courierMemberId, chunk),
            ),
          )
          .groupBy(orders.courierMemberId)
          .all();
        for (const count of counts) {
          if (count.courierMemberId) inProgress.set(count.courierMemberId, Number(count.count));
        }
      }

      return rows.map((row) => ({
        memberId: row.memberId,
        firstName: row.firstName,
        lastName: row.lastName,
        inProgressOrders: inProgress.get(row.memberId) ?? 0,
      }));
    },
  };
}
