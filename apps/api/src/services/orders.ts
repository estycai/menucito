import {
  DEFAULT_SETTINGS,
  ORDER_EXPORT_MAX,
  ORDER_THROTTLE,
  buildOrderMessage,
  canTransition,
  checkSlug,
  hoursStatus,
  localDateKey,
  localDayRange,
  orderTotals,
  planLimitsFor,
  quoteDelivery,
  toPublicOrder,
  unitPriceCents,
  CASH_TENDERED_MAX_CENTS,
  ORDER_EDIT_MESSAGES,
  PAYMENT_SPLIT_MESSAGES,
  formatArs,
  isOrderEditable,
  paymentBreakdown,
  splitCashProblem,
  type EditOrderItemsInput,
  type OrderEditCashChange,
  type OrderEditPreview,
  type CreateManualOrderRequest,
  type CreateManualOrderResponse,
  type CreateOrderRequest,
  type CreateOrderResponse,
  type OrderDetail,
  type OrderFiltersQuery,
  type OrderPaymentInfo,
  type OrderSource,
  type OrderStatus,
  type PaymentStatus,
  type StoreSettings,
  type UpdateOrderPaymentMethodInput,
} from "@menucito/shared";
import type { IngredientRow, ProductRow, RestaurantRow } from "../db/schema";
import { createCashRepository, type CashRepository } from "../repositories/cash";
import { createDeliveryRepository, type DeliveryRepository } from "../repositories/delivery";
import { createHoursRepository, type HoursRepository } from "../repositories/hours";
import { UniqueViolationError } from "../repositories/errors";
import { createIngredientsRepository, type IngredientsRepository } from "../repositories/ingredients";
import {
  createOrdersRepository,
  type InsertOrderData,
  type ListOrdersFilter,
  type ReplaceOrderItemsData,
  type OrdersRepository,
} from "../repositories/orders";
import { createProductsRepository, type ProductsRepository } from "../repositories/products";
import { createMembersRepository, type MembersRepository } from "../repositories/members";
import { createRestaurantsRepository, type RestaurantsRepository } from "../repositories/restaurants";
import { createSettingsRepository, type SettingsRepository } from "../repositories/settings";
import {
  BelowMinimumError,
  CashSessionClosedError,
  ConcurrentModificationError,
  CourierRequiredError,
  DeliveryLocationRequiredError,
  DomainError,
  ExportTooLargeError,
  FulfillmentNotOfferedError,
  InvalidTransitionError,
  LocalPausedError,
  OrderNotEditableError,
  OrderNotFoundError,
  OrderNumberConflictError,
  OrderSettledError,
  OutOfCoverageError,
  PaymentMethodNotAcceptedError,
  PaymentLockedError,
  PriceChangedError,
  ProductUnavailableError,
  RestaurantNotFoundError,
  StoreClosedError,
  StorePausedError,
  TooManyOrdersError,
  ValidationError,
} from "./errors";
import { buildOrderSplitIncomeRows } from "./cash";
import { deliversByZones } from "./delivery";
import { ordersToCsv } from "./orders-csv";
import { MenuNotFoundError } from "./public-menu";

/** Attempts at inserting an order whose number keeps colliding with concurrent orders. */
const ORDER_INSERT_ATTEMPTS = 3;

/** The part of an order request both creation paths share (public menu and manual load). */
type OrderDraft = Pick<
  CreateOrderRequest,
  | "items"
  | "customer"
  | "fulfillment"
  | "paymentMethod"
  | "splitCashCents"
  | "cashTenderedCents"
  | "clientOrderId"
  | "expectedTotalCents"
  | "tipCents"
  | "delivery"
>;

interface OrderWriteDependencies {
  orders: OrdersRepository;
  products: ProductsRepository;
  ingredients: IngredientsRepository;
  delivery: DeliveryRepository;
}

export interface PublicOrdersDependencies extends OrderWriteDependencies {
  restaurants: RestaurantsRepository;
  settings: SettingsRepository;
  hours: HoursRepository;
  now?: () => Date;
  generateId?: () => string;
}

/** How a delivery is priced and where it goes; takeaway orders get no shipping and no address. */
interface DeliveryTerms {
  shippingCents: number;
  /** Minimum subtotal: the zone's when it has one, else the store's. */
  minOrderCents: number | null;
  deliveryAddress: string | null;
  delivery: InsertOrderData["delivery"];
}

/** Response of a placed (or replayed) order: the public order, its WhatsApp link and the transfer details. */
function buildCreateOrderResponse(
  order: OrderDetail,
  restaurant: Pick<RestaurantRow, "name" | "whatsapp">,
  settings: StoreSettings,
): CreateOrderResponse {
  const transfer = settings.paymentMethods.find((pm) => pm.method === "transfer");
  const payment: OrderPaymentInfo | null =
    order.paymentMethod === "transfer" || order.paymentMethod === "split"
      ? { alias: transfer?.alias ?? null, holderName: transfer?.holderName ?? null }
      : null;
  const whatsappUrl = `https://wa.me/${restaurant.whatsapp}?text=${encodeURIComponent(
    buildOrderMessage(order, { restaurantName: restaurant.name, payment }),
  )}`;
  return { order: toPublicOrder(order), whatsappUrl, payment };
}

interface PriceItemsInput {
  items: CreateOrderRequest["items"];
  productsById: ReadonlyMap<string, ProductRow>;
  ingredientsByProduct: ReadonlyMap<string, IngredientRow[]>;
  /** Whether the plan lets the diner customize ingredients. */
  withIngredients: boolean;
  generateId: () => string;
}

/**
 * Validates every requested line against the current menu and prices it from the database (never
 * from the client). Returns the item rows to insert and the subtotal.
 */
function priceItems({ items, productsById, ingredientsByProduct, withIngredients, generateId }: PriceItemsInput): {
  items: InsertOrderData["items"];
  subtotalCents: number;
} {
  let subtotalCents = 0;
  const rows: InsertOrderData["items"] = [];

  for (const [position, itemReq] of items.entries()) {
    const product = productsById.get(itemReq.productId);
    if (!product || !product.available) {
      throw new ProductUnavailableError(product ? product.name : "Producto no disponible");
    }

    const prodIngredients = ingredientsByProduct.get(product.id) ?? [];
    const ingredientsByName = new Map(prodIngredients.map((i) => [i.name, i]));
    const choices = itemReq.choices ?? {};

    if (!withIngredients) {
      // On Basic plan, only empty choices (or choosing included quantity) are allowed
      for (const [name, qty] of Object.entries(choices)) {
        const ing = ingredientsByName.get(name);
        if (ing && qty === ing.includedQty) {
          continue;
        }
        throw new ValidationError("El plan no permite ingredientes personalizados");
      }
    } else {
      // Validate choices against published ingredients
      for (const [name, qty] of Object.entries(choices)) {
        const ing = ingredientsByName.get(name);
        if (!ing) {
          throw new ValidationError(`El ingrediente "${name}" no existe en el producto`);
        }
        if (!Number.isInteger(qty) || qty < ing.minQty || qty > ing.maxQty) {
          throw new ValidationError(`Cantidad inválida para "${name}"`);
        }
      }
    }

    // Calculate unit price from base + extra
    const unitPrice = unitPriceCents({ priceCents: product.priceCents, ingredients: prodIngredients }, choices);

    // Build options_json only for differing quantities
    const differingOptions = prodIngredients
      .filter((ing) => {
        const chosen = choices[ing.name];
        return chosen !== undefined && chosen !== ing.includedQty;
      })
      .map((ing) => ({
        name: ing.name,
        quantity: choices[ing.name]!,
        includedQty: ing.includedQty,
        extraPriceCents: ing.extraPriceCents,
      }));

    rows.push({
      id: generateId(),
      productId: product.id,
      position,
      name: product.name,
      unitPriceCents: unitPrice,
      quantity: itemReq.quantity,
      optionsJson: differingOptions.length > 0 ? JSON.stringify(differingOptions) : null,
    });

    subtotalCents += unitPrice * itemReq.quantity;
  }

  return { items: rows, subtotalCents };
}

/**
 * Shipping, minimum and address of the order. A store in `zones` mode quotes the geocoded address
 * (`OUT_OF_COVERAGE` when no active zone covers it); a `flat` store charges its single price and keeps
 * the typed address, taking the geocoded one only when there is none.
 */
async function deliveryTerms(
  delivery: DeliveryRepository,
  restaurant: RestaurantRow,
  storeSettings: StoreSettings,
  req: OrderDraft,
  subtotalCents: number,
  generateId: () => string,
): Promise<DeliveryTerms> {
  const flat: DeliveryTerms = {
    shippingCents: storeSettings.shippingCents,
    minOrderCents: storeSettings.minOrderCents,
    deliveryAddress: null,
    delivery: null,
  };
  if (req.fulfillment !== "delivery") return flat;

  const location = await delivery.findLocation(restaurant.id);
  if (!deliversByZones(restaurant, location)) {
    return { ...flat, deliveryAddress: req.customer.address ?? req.delivery?.formattedAddress ?? null };
  }

  const address = req.delivery;
  if (!address) throw new DeliveryLocationRequiredError();
  const quote = quoteDelivery({
    zones: await delivery.listZones(restaurant.id),
    origin: { lat: location.lat, lng: location.lng },
    point: { lat: address.lat, lng: address.lng },
    subtotalCents,
  });
  if (!quote.covered) throw new OutOfCoverageError();

  return {
    shippingCents: quote.shippingCents,
    minOrderCents: quote.minOrderCents ?? storeSettings.minOrderCents,
    deliveryAddress: address.formattedAddress,
    delivery: {
      addressId: generateId(),
      lat: address.lat,
      lng: address.lng,
      placeId: address.placeId,
      formattedAddress: address.formattedAddress,
      locality: address.locality,
      unit: address.unit,
      betweenStreets: address.betweenStreets,
      label: address.label,
      zoneId: quote.zoneId,
      zoneName: quote.zoneName,
      distanceM: quote.distanceM,
    },
  };
}

/**
 * Inserts the order, retrying when its number collides with a concurrent order. A token collision
 * means a concurrent request with the same `clientOrderId` won: its order is returned as resent (a
 * replay is a 200). Any other failure is rethrown untouched.
 */
async function insertOrder(
  orders: OrdersRepository,
  data: InsertOrderData,
): Promise<{ order: OrderDetail; resent: boolean }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return { order: await orders.insertOrder(data), resent: false };
    } catch (error) {
      if (!(error instanceof UniqueViolationError)) throw error;
      if (error.columns.includes("client_token")) {
        const raced = await orders.findByToken(data.restaurantId, data.clientToken);
        if (raced) return { order: raced, resent: true };
        throw error;
      }
      if (!error.columns.includes("number")) throw error;
      if (attempt >= ORDER_INSERT_ATTEMPTS) throw new OrderNumberConflictError();
    }
  }
}

/**
 * Steps shared by every order-creation path: offered fulfillment and payment method, prices from the
 * database, delivery terms, minimum, totals, expected total, split and insert. Pause, hours and rate
 * limits stay in the public path: an employee loading a counter order skips them.
 */
async function writeOrder(
  deps: OrderWriteDependencies,
  restaurant: RestaurantRow,
  storeSettings: StoreSettings,
  req: OrderDraft,
  extra: {
    source: OrderSource;
    notes: string | null;
    whatsappOptIn: boolean;
    whatsappOptInSource: "web" | "manual";
  },
  now: () => Date,
  generateId: () => string,
): Promise<{ order: OrderDetail; resent: boolean }> {
  // 1. Fulfillment check
  if (req.fulfillment === "delivery" && !restaurant.delivery) throw new FulfillmentNotOfferedError();
  if (req.fulfillment === "takeaway" && !restaurant.takeaway) throw new FulfillmentNotOfferedError();

  // 2. Payment method check: split also needs cash and transfer enabled.
  const chosenMethod = storeSettings.paymentMethods.find((pm) => pm.method === req.paymentMethod);
  const splitReady =
    req.paymentMethod !== "split" ||
    (storeSettings.paymentMethods.some((pm) => pm.method === "cash" && pm.enabled) &&
      storeSettings.paymentMethods.some((pm) => pm.method === "transfer" && pm.enabled));
  if (req.paymentMethod === "split" && (!chosenMethod?.enabled || !splitReady)) {
    throw new ValidationError(PAYMENT_SPLIT_MESSAGES.splitNeedsBoth);
  }
  if (!chosenMethod || !chosenMethod.enabled) throw new PaymentMethodNotAcceptedError();

  // 3. Products and ingredient choices
  const allProducts = await deps.products.list(restaurant.id);
  const withIngredients = planLimitsFor(restaurant.plan).customIngredients;
  const allIngredients = withIngredients ? await deps.ingredients.listByRestaurant(restaurant.id) : [];
  const ingredientsByProduct = new Map<string, IngredientRow[]>();
  for (const row of allIngredients) {
    const list = ingredientsByProduct.get(row.productId) ?? [];
    list.push(row);
    ingredientsByProduct.set(row.productId, list);
  }

  const priced = priceItems({
    items: req.items,
    productsById: new Map(allProducts.map((p) => [p.id, p])),
    ingredientsByProduct,
    withIngredients,
    generateId,
  });

  // 4. Delivery terms: the flat price, or the quote of the address's zone (the subtotal decides free
  // shipping, so it goes after pricing)
  const terms = await deliveryTerms(deps.delivery, restaurant, storeSettings, req, priced.subtotalCents, generateId);

  // 5. Minimum order check against the subtotal, not the total with shipping; a zone's minimum
  // replaces the store's.
  if (terms.minOrderCents !== null && priced.subtotalCents < terms.minOrderCents) {
    throw new BelowMinimumError();
  }

  // 6. Total calculation and expected total check
  const totals = orderTotals({
    subtotalCents: priced.subtotalCents,
    shippingCents: terms.shippingCents,
    tipCents: req.tipCents,
    fulfillment: req.fulfillment,
  });
  if (req.expectedTotalCents !== totals.totalCents) throw new PriceChangedError();
  // The split is validated against the total recalculated from the database, not the client's.
  if (req.paymentMethod === "split") {
    const splitProblem =
      typeof req.splitCashCents !== "number"
        ? "splitRange"
        : splitCashProblem(req.splitCashCents, totals.totalCents, totals.tipCents);
    if (splitProblem) throw new ValidationError(PAYMENT_SPLIT_MESSAGES[splitProblem]);
  }
  if (req.cashTenderedCents !== null && req.cashTenderedCents > CASH_TENDERED_MAX_CENTS) {
    throw new ValidationError(PAYMENT_SPLIT_MESSAGES.tenderedTooHigh);
  }

  // 7. Write the order
  return insertOrder(deps.orders, {
    orderId: generateId(),
    restaurantId: restaurant.id,
    clientToken: req.clientOrderId,
    customerId: generateId(),
    customerName: req.customer.name,
    customerPhone: req.customer.phone,
    deliveryAddress: terms.deliveryAddress,
    delivery: terms.delivery,
    fulfillment: req.fulfillment,
    paymentMethod: req.paymentMethod,
    source: extra.source,
    whatsappOptIn: extra.whatsappOptIn,
    whatsappOptInSource: extra.whatsappOptInSource,
    notes: extra.notes,
    splitCashCents: req.splitCashCents,
    cashTenderedCents: req.cashTenderedCents,
    ...totals,
    createdAt: now(),
    items: priced.items,
  });
}

export function createPublicOrdersService({
  restaurants,
  settings,
  orders,
  products,
  ingredients,
  delivery,
  hours,
  now = () => new Date(),
  generateId = () => crypto.randomUUID(),
}: PublicOrdersDependencies) {
  return {
    async createOrder(
      slug: string,
      req: CreateOrderRequest,
    ): Promise<{ status: 200 | 201; response: CreateOrderResponse }> {
      // 1. Slug check
      if (checkSlug(slug)) throw new MenuNotFoundError();

      // 2. Restaurant lookup
      const restaurant = await restaurants.findBySlug(slug);
      if (!restaurant) throw new MenuNotFoundError();
      // A locale paused by a plan downgrade takes no orders (diner wording: the owner's plan is not their business).
      if (restaurant.pausedAt) throw new LocalPausedError("Este local no está disponible por ahora");

      // 3. Idempotency: a known clientOrderId replays the stored order
      const existing = await orders.findByToken(restaurant.id, req.clientOrderId);
      const storedSettings = await settings.findSettings(restaurant.id);
      if (!storedSettings) {
        console.warn(`[orders] restaurant ${restaurant.id} missing settings row, using safe defaults`);
      }
      const storeSettings = storedSettings ?? DEFAULT_SETTINGS;

      if (existing) {
        return { status: 200, response: buildCreateOrderResponse(existing, restaurant, storeSettings) };
      }

      // 4. Pause check
      if (!storeSettings.acceptingOrders) {
        throw new StorePausedError();
      }

      // 4b. Opening hours: closed for this fulfillment refuses the order, unless the store takes
      // orders outside its hours. A store without hours is always open.
      const slots = await hours.listSlots(restaurant.id);
      const status = hoursStatus({ slots, acceptOrdersOutsideHours: storeSettings.acceptOrdersOutsideHours }, now(), req.fulfillment);
      if (!status.canOrder) {
        throw new StoreClosedError();
      }

      // 5. Phone throttle: at most 3 orders in 10 minutes
      const since = new Date(now().getTime() - ORDER_THROTTLE.windowMs);
      const recentCount = await orders.countRecentByPhone(restaurant.id, req.customer.phone, since);
      if (recentCount >= ORDER_THROTTLE.maxOrders) {
        throw new TooManyOrdersError();
      }

      // 6-12. Offered options, prices from the database, delivery terms, minimum, totals and insert.
      const { order, resent } = await writeOrder(
        { orders, products, ingredients, delivery },
        restaurant,
        storeSettings,
        req,
        { source: "web", notes: null, whatsappOptIn: true, whatsappOptInSource: "web" },
        now,
        generateId,
      );

      // 13. Build response
      return { status: resent ? 200 : 201, response: buildCreateOrderResponse(order, restaurant, storeSettings) };
    },
  };
}

export type PublicOrdersService = ReturnType<typeof createPublicOrdersService>;

export function publicOrdersServiceFor(db: D1Database): PublicOrdersService {
  return createPublicOrdersService({
    restaurants: createRestaurantsRepository(db),
    settings: createSettingsRepository(db),
    orders: createOrdersRepository(db),
    products: createProductsRepository(db),
    ingredients: createIngredientsRepository(db),
    delivery: createDeliveryRepository(db),
    hours: createHoursRepository(db),
  });
}

/** Turns the validated query into the repository filter: local calendar days become UTC bounds. */
function toListFilter(query: OrderFiltersQuery): ListOrdersFilter {
  const { from, to, ...rest } = query;
  const filter: ListOrdersFilter = { ...rest };
  if (from) filter.fromMs = localDayRange(from)[0];
  if (to) filter.toMs = localDayRange(to)[1];
  return filter;
}

export interface OwnerOrdersDependencies extends OrderWriteDependencies {
  restaurants: RestaurantsRepository;
  settings: SettingsRepository;
  /** Needed to validate the courier of an assignment and to know if a member has orders. */
  members: MembersRepository;
  cash: CashRepository;
  now?: () => Date;
  generateId?: () => string;
}

export function createOwnerOrdersService({
  orders,
  restaurants,
  settings,
  products,
  ingredients,
  delivery,
  members,
  cash,
  now = () => new Date(),
  generateId = () => crypto.randomUUID(),
}: OwnerOrdersDependencies) {
  /**
   * Marks an order paid or pending. Paid enters the open cash when the money lands there: any
   * transfer, and cash or split takeaway. Delivery cash and split orders stay "to settle" until
   * someone taps "Ingresar a la caja" (change 14b). Shared by the owner route and the manual creation.
   */
  async function updatePayment(
    restaurantId: string,
    member: { memberId: string },
    orderId: string,
    targetPaymentStatus: PaymentStatus,
  ) {
    const current = await orders.findDetail(restaurantId, orderId);
    if (!current) throw new OrderNotFoundError();

    if (current.paymentStatus === targetPaymentStatus) return current;

    if (targetPaymentStatus === "pending") {
      if (current.cashSessionId || current.settledAt != null) {
        if (current.cashSessionId) {
          const session = await cash.findSession(restaurantId, current.cashSessionId);
          if (!session || session.closedAt) throw new CashSessionClosedError();
        }
        throw new OrderSettledError();
      }
      const reverted = await orders.updatePaymentStatus(restaurantId, orderId, "pending", now());
      if (!reverted) throw new OrderNotFoundError();
      return reverted;
    }

    const open = await cash.findOpenSession(restaurantId);
    // A cancelled order is never money that reached the drawer.
    const entersCash =
      current.status !== "cancelled" &&
      (current.paymentMethod === "transfer" || current.fulfillment === "takeaway");
    const cashSessionId = entersCash ? (open?.id ?? null) : null;
    const paidAt = now();
    let rows: ReturnType<typeof buildOrderSplitIncomeRows> = [];
    if (current.paymentMethod === "split" && cashSessionId) {
      const record = await members.findInRestaurant(restaurantId, member.memberId);
      const name = record ? `${record.member.firstName} ${record.member.lastName}`.trim() || "Usuario" : "Usuario";
      rows = buildOrderSplitIncomeRows(
        current,
        restaurantId,
        cashSessionId,
        member,
        name,
        paidAt,
        generateId,
      );
    }
    await cash.markOrderPaid(restaurantId, orderId, cashSessionId, paidAt, rows);

    const updated = await orders.findDetail(restaurantId, orderId);
    if (!updated) throw new OrderNotFoundError();
    return updated;
  }

  /** Name of a member for the cash movements it creates. */
  async function memberName(restaurantId: string, memberId: string): Promise<string> {
    const record = await members.findInRestaurant(restaurantId, memberId);
    return record ? `${record.member.firstName} ${record.member.lastName}`.trim() || "Usuario" : "Usuario";
  }

  /**
   * Change 22: everything an edit of the order's products would write, and the summary the employee
   * confirms. Existing lines keep their price; new ones are priced like a new order. Throws the domain
   * error that stops the edit (not editable, closed cash, minimum, split that no longer fits).
   */
  async function computeEdit(
    restaurantId: string,
    member: { memberId: string },
    orderId: string,
    input: EditOrderItemsInput,
  ): Promise<{ preview: OrderEditPreview; write: ReplaceOrderItemsData }> {
    const current = await orders.findDetail(restaurantId, orderId);
    if (!current) throw new OrderNotFoundError();
    if (!isOrderEditable(current)) throw new OrderNotEditableError();
    if (input.expectedUpdatedAt !== current.updatedAt) throw new ConcurrentModificationError();

    const session = current.cashSessionId ? await cash.findSession(restaurantId, current.cashSessionId) : null;
    if (current.cashSessionId && (!session || session.closedAt)) throw new CashSessionClosedError();

    const restaurant = await restaurants.findById(restaurantId);
    if (!restaurant) throw new RestaurantNotFoundError();
    const storeSettings = (await settings.findSettings(restaurantId)) ?? DEFAULT_SETTINGS;

    // Lines: existing ones keep their snapshot, new ones are priced from the database.
    const existingById = new Map(current.items.map((item) => [item.id, item]));
    const used = new Set<string>();
    const newRequests = input.items.flatMap((line) =>
      line.productId ? [{ productId: line.productId, quantity: line.quantity, choices: line.choices }] : [],
    );
    let pricedNew: InsertOrderData["items"] = [];
    if (newRequests.length > 0) {
      const withIngredients = planLimitsFor(restaurant.plan).customIngredients;
      const allIngredients = withIngredients ? await ingredients.listByRestaurant(restaurantId) : [];
      const ingredientsByProduct = new Map<string, IngredientRow[]>();
      for (const row of allIngredients) {
        const list = ingredientsByProduct.get(row.productId) ?? [];
        list.push(row);
        ingredientsByProduct.set(row.productId, list);
      }
      pricedNew = priceItems({
        items: newRequests,
        productsById: new Map((await products.list(restaurantId)).map((p) => [p.id, p])),
        ingredientsByProduct,
        withIngredients,
        generateId,
      }).items;
    }

    const items: ReplaceOrderItemsData["items"] = [];
    let nextNew = 0;
    for (const [position, line] of input.items.entries()) {
      if (line.itemId) {
        const item = existingById.get(line.itemId);
        if (!item) throw new ValidationError(ORDER_EDIT_MESSAGES.lineUnknown);
        if (used.has(item.id)) throw new ValidationError(ORDER_EDIT_MESSAGES.lineRepeated);
        used.add(item.id);
        items.push({
          id: item.id,
          productId: item.productId,
          position,
          name: item.name,
          unitPriceCents: item.unitPriceCents,
          quantity: line.quantity,
          optionsJson: item.options && item.options.length > 0 ? JSON.stringify(item.options) : null,
          notes: item.notes,
        });
      } else {
        const priced = pricedNew[nextNew++]!;
        items.push({ ...priced, position, notes: null });
      }
    }
    const subtotalCents = items.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);

    // Shipping: a zones store quotes the saved point again (free shipping depends on the subtotal);
    // otherwise, or when the zones no longer cover it, the order keeps what it was charged.
    let shippingCents = current.fulfillment === "delivery" ? current.shippingCents : 0;
    let minOrderCents = storeSettings.minOrderCents;
    const point = current.deliveryLocation;
    if (current.fulfillment === "delivery" && point) {
      const location = await delivery.findLocation(restaurantId);
      if (deliversByZones(restaurant, location)) {
        const quote = quoteDelivery({
          zones: await delivery.listZones(restaurantId),
          origin: { lat: location.lat, lng: location.lng },
          point: { lat: point.lat, lng: point.lng },
          subtotalCents,
        });
        if (quote.covered) {
          shippingCents = quote.shippingCents;
          minOrderCents = quote.minOrderCents ?? storeSettings.minOrderCents;
        }
      }
    }
    if (minOrderCents !== null && subtotalCents < minOrderCents) throw new BelowMinimumError();

    const totals = orderTotals({
      subtotalCents,
      shippingCents,
      tipCents: current.tipCents,
      fulfillment: current.fulfillment,
    });
    const differenceCents = totals.totalCents - current.totalCents;

    let splitCashCents: number | null = null;
    if (current.paymentMethod === "split") {
      const before = current.splitCashCents ?? 0;
      splitCashCents = input.splitDifferenceMethod === "cash" ? before + differenceCents : before;
      if (splitCashProblem(splitCashCents, totals.totalCents, totals.tipCents)) {
        throw new ValidationError(ORDER_EDIT_MESSAGES.splitInvalid);
      }
    }
    const breakdown = paymentBreakdown({
      totalCents: totals.totalCents,
      paymentMethod: current.paymentMethod,
      splitCashCents,
      cashTenderedCents: null,
    });
    // A tendered amount that no longer covers the cash part is dropped: the change is sorted out there.
    const cashTenderedCents =
      current.cashTenderedCents !== null && current.cashTenderedCents >= breakdown.cashCents
        ? current.cashTenderedCents
        : null;

    // "Ajustar caja": what moves in the open session, or why nothing does.
    const paid = current.paymentStatus === "paid";
    const cashChanges: OrderEditCashChange[] = [];
    let cashNote: string | null = null;
    let splitIncomes: ReplaceOrderItemsData["splitIncomes"] = null;
    const at = now();
    if (paid && session) {
      if (current.paymentMethod === "split") {
        const updatedOrder = { ...current, totalCents: totals.totalCents, splitCashCents, paymentBreakdown: breakdown };
        const rows = buildOrderSplitIncomeRows(
          updatedOrder,
          restaurantId,
          session.id,
          member,
          await memberName(restaurantId, member.memberId),
          at,
          generateId,
        );
        splitIncomes = { sessionId: session.id, rows };
        cashChanges.push(
          { label: `Ingreso en efectivo del pedido #${current.number}`, fromCents: current.paymentBreakdown.cashCents, toCents: breakdown.cashCents },
          {
            label: `Ingreso por transferencia del pedido #${current.number}`,
            fromCents: current.paymentBreakdown.transferCents,
            toCents: breakdown.transferCents,
          },
        );
      } else if (current.paymentMethod === "cash") {
        cashChanges.push({ label: `Venta en efectivo del pedido #${current.number}`, fromCents: current.totalCents, toCents: totals.totalCents });
      } else {
        cashChanges.push({
          label: `Venta por transferencia del pedido #${current.number}`,
          fromCents: current.totalCents - current.tipCents,
          toCents: totals.totalCents - totals.tipCents,
        });
      }
    } else if (paid && current.fulfillment === "delivery" && current.paymentMethod !== "transfer") {
      cashNote = `El repartidor tiene que cobrar ${formatArs(breakdown.cashCents)} en efectivo. Entra a la caja al rendir.`;
    } else if (paid) {
      cashNote = "El pedido se cobró sin una caja abierta: la caja no se mueve.";
    }

    const write: ReplaceOrderItemsData = {
      expectedUpdatedAt: current.updatedAt,
      // Strictly after the read, so a second edit computed from the same read never matches again.
      updatedAt: new Date(Math.max(at.getTime(), current.updatedAt + 1)),
      items,
      subtotalCents,
      shippingCents: totals.shippingCents,
      totalCents: totals.totalCents,
      splitCashCents,
      cashTenderedCents,
      splitIncomes,
    };
    return {
      preview: {
        subtotalCents,
        shippingCents: totals.shippingCents,
        tipCents: totals.tipCents,
        totalCents: totals.totalCents,
        previousTotalCents: current.totalCents,
        differenceCents,
        splitCashCents,
        cashTenderedCents,
        paid,
        cashChanges,
        cashNote,
      },
      write,
    };
  }

  return {
    /** Change 22: the totals and cash moves an edit of the products would make, without writing. */
    async previewItems(restaurantId: string, member: { memberId: string }, orderId: string, input: EditOrderItemsInput) {
      return (await computeEdit(restaurantId, member, orderId, input)).preview;
    },

    /** Change 22: saves the edited products (and adjusts the open cash of a paid split order). */
    async editItems(restaurantId: string, member: { memberId: string }, orderId: string, input: EditOrderItemsInput) {
      const { preview, write } = await computeEdit(restaurantId, member, orderId, input);
      if (input.expectedTotalCents !== preview.totalCents) throw new PriceChangedError();
      if (!(await orders.replaceItems(restaurantId, orderId, write))) {
        const fresh = await orders.findDetail(restaurantId, orderId);
        if (!fresh) throw new OrderNotFoundError();
        if (!isOrderEditable(fresh)) throw new OrderNotEditableError();
        throw new ConcurrentModificationError();
      }
      const updated = await orders.findDetail(restaurantId, orderId);
      if (!updated) throw new OrderNotFoundError();
      return updated;
    },

    async list(restaurantId: string, query: OrderFiltersQuery) {
      return orders.list(restaurantId, toListFilter(query));
    },

    /** All-time orders (cancelled ones excluded) and customers, for "Resumen". */
    async totals(restaurantId: string) {
      return orders.lifetimeTotals(restaurantId);
    },

    async getDetail(restaurantId: string, orderId: string) {
      const order = await orders.findDetail(restaurantId, orderId);
      if (!order) throw new OrderNotFoundError();
      return order;
    },

    /**
     * Assigns a courier and passes the order to `sent` (decision 5). A `ready` or `sent` delivery
     * order changes; anything else is a 409. Two simultaneous assignments: the conditional write lets
     * one win and the other gets `CONCURRENT_MODIFICATION`.
     */
    async assignCourier(restaurantId: string, orderId: string, courierMemberId: string) {
      const current = await orders.findDetail(restaurantId, orderId);
      if (!current) throw new OrderNotFoundError();

      const courier = await members.findInRestaurant(restaurantId, courierMemberId);
      if (!courier || !courier.member.active || !courier.member.isCourier) {
        throw new ValidationError("courierMemberId: elegí un repartidor activo de tu local");
      }

      if (current.fulfillment !== "delivery" || (current.status !== "ready" && current.status !== "sent")) {
        throw new InvalidTransitionError();
      }

      const updated = await orders.assignCourierIf(restaurantId, orderId, courierMemberId, current.status, now());
      if (!updated) throw new ConcurrentModificationError();
      return updated;
    },

    async updateStatus(restaurantId: string, orderId: string, targetStatus: OrderStatus) {
      const current = await orders.findDetail(restaurantId, orderId);
      if (!current) throw new OrderNotFoundError();

      if (current.status === targetStatus) return current;

      if (!canTransition(current.status, targetStatus, current.fulfillment)) {
        throw new InvalidTransitionError();
      }

      // To `sent` only through `assignCourier`: that is the only path that picks who carries it.
      if (targetStatus === "sent") throw new CourierRequiredError();

      const at = now();
      const updated =
        targetStatus === "delivered"
          ? await orders.markDeliveredIf(restaurantId, orderId, current.status, { markPaid: current.paymentMethod === "cash" || current.paymentMethod === "split" }, at)
          : await orders.updateStatusIf(restaurantId, orderId, current.status, targetStatus, at);

      if (!updated) {
        const fresh = await orders.findDetail(restaurantId, orderId);
        if (fresh && fresh.status === targetStatus) return fresh;
        throw new InvalidTransitionError();
      }

      // Cancelling while the session is open takes the order out of its totals; the automatic split
      // incomes go with it. A closed session is a snapshot and never changes.
      if (targetStatus === "cancelled" && current.cashSessionId) {
        const open = await cash.findOpenSession(restaurantId);
        if (open && open.id === current.cashSessionId) {
          await cash.deleteOrderSplitIncomes(restaurantId, open.id, orderId);
        }
      }

      return updated;
    },

    /**
     * Creates an order loaded by an employee (counter or WhatsApp). It skips pause, opening hours and
     * the phone throttle; the rest of the rules are the public ones. `markPaid` marks it paid after
     * inserting: if that fails the order stays created and the response carries `paymentError`.
     */
    async createManualOrder(
      restaurantId: string,
      member: { memberId: string },
      req: CreateManualOrderRequest,
    ): Promise<{ status: 200 | 201; order: CreateManualOrderResponse }> {
      const restaurant = await restaurants.findById(restaurantId);
      if (!restaurant) throw new RestaurantNotFoundError();

      const existing = await orders.findByToken(restaurantId, req.clientOrderId);
      if (existing) return { status: 200, order: existing };

      const storedSettings = await settings.findSettings(restaurantId);
      if (!storedSettings) {
        console.warn(`[orders] restaurant ${restaurantId} missing settings row, using safe defaults`);
      }
      const storeSettings = storedSettings ?? DEFAULT_SETTINGS;

      const { order, resent } = await writeOrder(
        { orders, products, ingredients, delivery },
        restaurant,
        storeSettings,
        req,
        {
          source: req.source,
          notes: req.notes,
          whatsappOptIn: req.whatsappConsent,
          whatsappOptInSource: "manual",
        },
        now,
        generateId,
      );
      // A concurrent retry with the same token won: return its order without marking anything again.
      if (resent) return { status: 200, order };

      if (!req.markPaid) return { status: 201, order };

      try {
        return { status: 201, order: await updatePayment(restaurantId, member, order.id, "paid") };
      } catch (error) {
        const code = error instanceof DomainError ? error.code : "PAYMENT_FAILED";
        return { status: 201, order: { ...order, paymentError: code } };
      }
    },

    updatePayment,

    /**
     * Changes the payment method of an order that is not paid nor cancelled. Moving to cash drops the
     * tip and recalculates the total (a tip only exists with transfer).
     */
    async updatePaymentMethod(
      restaurantId: string,
      orderId: string,
      input: UpdateOrderPaymentMethodInput,
    ) {
      const current = await orders.findDetail(restaurantId, orderId);
      if (!current) throw new OrderNotFoundError();
      if (current.paymentStatus === "paid" || current.cashSessionId || current.settledAt != null) {
        throw new PaymentLockedError();
      }
      // A cancelled order is closed, and a delivered one already settled its tip and the cash the
      // courier collected: changing its method would leave it unpaid forever.
      if (current.status === "cancelled" || current.status === "delivered") throw new InvalidTransitionError();
      if (input.expectedStatus !== current.status) {
        throw new ConcurrentModificationError();
      }

      const totals = orderTotals({
        subtotalCents: current.subtotalCents,
        shippingCents: current.shippingCents,
        tipCents: input.paymentMethod === "cash" ? 0 : current.tipCents,
        fulfillment: current.fulfillment,
      });
      const splitCashCents = input.paymentMethod === "split" ? (input.splitCashCents ?? null) : null;
      if (input.paymentMethod === "split") {
        const splitProblem =
          splitCashCents === null ? "splitRange" : splitCashProblem(splitCashCents, totals.totalCents, totals.tipCents);
        if (splitProblem) throw new ValidationError(PAYMENT_SPLIT_MESSAGES[splitProblem]);
      }
      const cashTenderedCents =
        input.paymentMethod === "transfer" ? null : (input.cashTenderedCents ?? null);
      if (cashTenderedCents !== null) {
        const cashCents = input.paymentMethod === "cash" ? totals.totalCents : (splitCashCents ?? 0);
        if (cashTenderedCents < cashCents) {
          throw new ValidationError(PAYMENT_SPLIT_MESSAGES.tenderedTooLow);
        }
      }

      const updated = await orders.updatePaymentMethodIf(
        restaurantId,
        orderId,
        current.status,
        {
          paymentMethod: input.paymentMethod,
          splitCashCents,
          cashTenderedCents,
          tipCents: totals.tipCents,
          totalCents: totals.totalCents,
        },
        now(),
      );
      if (updated) return updated;

      const fresh = await orders.findDetail(restaurantId, orderId);
      if (!fresh) throw new OrderNotFoundError();
      if (fresh.status === "cancelled" || fresh.status === "delivered") throw new InvalidTransitionError();
      if (fresh.paymentStatus === "paid") throw new PaymentLockedError();
      throw new ConcurrentModificationError();
    },

    async exportCsv(restaurantId: string, query: OrderFiltersQuery) {
      // One row past the cap tells "too many" apart from "exactly the cap".
      const list = await orders.listForExport(restaurantId, toListFilter(query), ORDER_EXPORT_MAX + 1);
      if (list.length > ORDER_EXPORT_MAX) {
        throw new ExportTooLargeError();
      }
      const csv = ordersToCsv(list);
      const filename = `pedidos-${localDateKey(now().getTime())}.csv`;
      return { csv, filename };
    },
  };
}

export type OwnerOrdersService = ReturnType<typeof createOwnerOrdersService>;

export function ordersServiceFor(db: D1Database): OwnerOrdersService {
  return createOwnerOrdersService({
    orders: createOrdersRepository(db),
    restaurants: createRestaurantsRepository(db),
    settings: createSettingsRepository(db),
    products: createProductsRepository(db),
    ingredients: createIngredientsRepository(db),
    delivery: createDeliveryRepository(db),
    members: createMembersRepository(db),
    cash: createCashRepository(db),
  });
}
