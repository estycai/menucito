import {
  DEFAULT_SETTINGS,
  ORDER_EXPORT_MAX,
  ORDER_THROTTLE,
  buildOrderMessage,
  canTransition,
  checkSlug,
  couponDiscount,
  couponRejectMessage,
  hoursStatus,
  localDateKey,
  localMonthStartMs,
  localDayRange,
  normalizeAddonSelections,
  orderTotals,
  planLimitsFor,
  quoteDelivery,
  toPublicOrder,
  CASH_TENDERED_MAX_CENTS,
  ORDER_EDIT_MESSAGES,
  PAYMENT_SPLIT_MESSAGES,
  formatArs,
  formatOrderItemName,
  isManualDelivery,
  isOrderEditable,
  paymentBreakdown,
  splitCashProblem,
  type AddressLabel,
  type CouponKind,
  type CouponScope,
  type CouponValidationResponse,
  type EditOrderItemsInput,
  type OrderEditCashChange,
  type OrderEditCouponRemoved,
  type OrderEditPreview,
  type CreateManualOrderRequest,
  type CreateManualOrderResponse,
  type CreateOrderRequest,
  type CreateOrderResponse,
  type OrderDetail,
  type OrderFiltersQuery,
  type OrderItemOption,
  type OrderPaymentInfo,
  type OrderSource,
  type OrderStatus,
  type PaymentStatus,
  type PriceChangeDetail,
  type StoreSettings,
  type UpdateOrderPaymentMethodInput,
  type ValidateCouponRequest,
} from "@menucito/shared";
import type { AddonGroupRow, AddonRow, ProductRow, ProductVariantRow, RestaurantRow } from "../db/schema";
import { createAddonGroupsRepository, type AddonGroupsRepository } from "../repositories/addon-groups";
import { createCashRepository, type CashRepository } from "../repositories/cash";
import { createCouponsRepository, type CouponsRepository } from "../repositories/coupons";
import { createDeliveryRepository, type DeliveryRepository } from "../repositories/delivery";
import { createHoursRepository, type HoursRepository } from "../repositories/hours";
import { UniqueViolationError } from "../repositories/errors";
import {
  CouponLimitRaceError,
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
import { createVariantsRepository, type VariantsRepository } from "../repositories/variants";
import {
  AddonSelectionError,
  BelowMinimumError,
  CashSessionClosedError,
  ConcurrentModificationError,
  CouponNoLongerAppliesError,
  CouponRejectedError,
  CourierRequiredError,
  DeliveryLocationRequiredError,
  DomainError,
  ExportTooLargeError,
  FulfillmentNotOfferedError,
  InvalidTransitionError,
  LocalPausedError,
  ManualAddressNotAllowedError,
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
  OrderLimitReachedError,
  StorePausedError,
  TooManyOrdersError,
  ValidationError,
  VariantRequiredError,
} from "./errors";
import { buildOrderSplitIncomeRows } from "./cash";
import { createCouponsService, type EvaluatedCoupon } from "./coupons";
import { deliversByZones } from "./delivery";
import { ordersToCsv } from "./orders-csv";
import { MenuNotFoundError } from "./public-menu";
import { placesDailyLimiterFor, type DailyPlacesLimiter } from "./rate-limit";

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
  | "couponCode"
>;

interface OrderWriteDependencies {
  orders: OrdersRepository;
  products: ProductsRepository;
  variants: VariantsRepository;
  addonGroups?: AddonGroupsRepository;
  delivery: DeliveryRepository;
  coupons?: CouponsRepository;
}

export interface PublicOrdersDependencies extends OrderWriteDependencies {
  restaurants: RestaurantsRepository;
  settings: SettingsRepository;
  hours: HoursRepository;
  placesDailyLimit?: Pick<DailyPlacesLimiter, "isLimitReached">;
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
  deliveryFeePending: boolean;
  manualDeliveryDetails?: {
    unit: string | null;
    betweenStreets: string | null;
    label: AddressLabel | null;
  } | null;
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

interface LoadedAddonContext {
  groupsById: ReadonlyMap<string, AddonGroupRow>;
  addonsByGroup: ReadonlyMap<string, AddonRow[]>;
  groupIdsByProduct: ReadonlyMap<string, string[]>;
  withAddons: boolean;
}

async function loadAddonContext(
  addonGroups: AddonGroupsRepository | undefined,
  restaurantId: string,
  plan: string,
): Promise<LoadedAddonContext> {
  const withAddons = planLimitsFor(plan).variantsAndAddons && Boolean(addonGroups);
  if (!withAddons) {
    return { groupsById: new Map(), addonsByGroup: new Map(), groupIdsByProduct: new Map(), withAddons: false };
  }
  const [groups, allAddons, allLinks] = await Promise.all([
    addonGroups!.listGroups(restaurantId),
    addonGroups!.listAddonsByRestaurant(restaurantId),
    addonGroups!.listAssignmentsByRestaurant(restaurantId),
  ]);
  const addonsByGroup = new Map<string, AddonRow[]>();
  for (const row of allAddons) {
    const list = addonsByGroup.get(row.groupId) ?? [];
    list.push(row);
    addonsByGroup.set(row.groupId, list);
  }
  const groupOrder = new Map(groups.map((g, idx) => [g.id, idx]));
  const groupIdsByProduct = new Map<string, string[]>();
  for (const link of allLinks) {
    const list = groupIdsByProduct.get(link.productId) ?? [];
    list.push(link.groupId);
    groupIdsByProduct.set(link.productId, list);
  }
  for (const list of groupIdsByProduct.values()) {
    list.sort((a, b) => (groupOrder.get(a) ?? 0) - (groupOrder.get(b) ?? 0));
  }
  return {
    groupsById: new Map(groups.map((g) => [g.id, g])),
    addonsByGroup,
    groupIdsByProduct,
    withAddons: true,
  };
}

interface PriceItemsInput {
  items: CreateOrderRequest["items"];
  productsById: ReadonlyMap<string, ProductRow>;
  variantsByProduct: ReadonlyMap<string, ProductVariantRow[]>;
  addons: LoadedAddonContext;
  generateId: () => string;
}

/**
 * Validates every requested line against the current menu and prices it from the database (never
 * from the client). Returns the item rows to insert, the subtotal, and any descriptive price changes.
 */
function priceItems({ items, productsById, variantsByProduct, addons, generateId }: PriceItemsInput): {
  items: InsertOrderData["items"];
  subtotalCents: number;
  priceChanges: PriceChangeDetail[];
} {
  let subtotalCents = 0;
  const rows: InsertOrderData["items"] = [];
  const priceChanges: PriceChangeDetail[] = [];

  for (const [position, itemReq] of items.entries()) {
    const product = productsById.get(itemReq.productId);
    if (!product || !product.available) {
      throw new ProductUnavailableError(product ? product.name : "Producto no disponible");
    }

    const prodVariants = variantsByProduct.get(product.id) ?? [];
    let unitPrice = product.priceCents;
    let itemName = product.name;
    let variantId: string | null = null;

    if (prodVariants.length > 0) {
      if (!itemReq.variantId) {
        throw new VariantRequiredError(`Elegí una variante para ${product.name}`);
      }
      const variant = prodVariants.find((v) => v.id === itemReq.variantId);
      if (!variant || !variant.visible || !variant.available) {
        throw new ProductUnavailableError(
          variant ? formatOrderItemName(product.name, variant.name) : product.name,
        );
      }
      unitPrice = variant.priceCents;
      itemName = formatOrderItemName(product.name, variant.name);
      variantId = variant.id;
    } else if (itemReq.variantId) {
      throw new ProductUnavailableError(product.name);
    }

    // Validate & price addons (23b)
    const requestedAddons = normalizeAddonSelections(itemReq.addons ?? []);
    const optionsSnapshot: OrderItemOption[] = [];

    if (!addons.withAddons) {
      if (requestedAddons.length > 0) {
        throw new AddonSelectionError("Este local no tiene adicionales habilitados");
      }
    } else {
      const assignedGroupIds = addons.groupIdsByProduct.get(product.id) ?? [];
      // Active groups are visible and have at least 1 visible & available addon.
      const activeGroups: { group: AddonGroupRow; items: AddonRow[] }[] = [];
      const addonLookup = new Map<string, { group: AddonGroupRow; addon: AddonRow }>();
      for (const gid of assignedGroupIds) {
        const group = addons.groupsById.get(gid);
        if (!group || !group.visible) continue;
        const groupAddons = addons.addonsByGroup.get(gid) ?? [];
        const hasVisibleAvailable = groupAddons.some((a) => a.visible && a.available);
        if (!hasVisibleAvailable) continue;
        activeGroups.push({ group, items: groupAddons });
        for (const addon of groupAddons) {
          addonLookup.set(addon.id, { group, addon });
        }
      }

      const qtyByAddon = new Map<string, number>();
      const qtyByGroup = new Map<string, number>();
      for (const sel of requestedAddons) {
        const found = addonLookup.get(sel.addonId);
        if (!found) {
          throw new AddonSelectionError("Elegiste un adicional que no corresponde a este producto");
        }
        if (!found.addon.visible || !found.addon.available) {
          throw new ProductUnavailableError(`${found.addon.name} ya no está disponible`);
        }
        if (sel.quantity > found.addon.maxQty) {
          throw new AddonSelectionError(`Podés elegir hasta ${found.addon.maxQty} de ${found.addon.name}`, {
            groupId: found.group.id,
            groupTitle: found.group.title,
          });
        }
        qtyByAddon.set(found.addon.id, sel.quantity);
        qtyByGroup.set(found.group.id, (qtyByGroup.get(found.group.id) ?? 0) + sel.quantity);
      }

      for (const { group, items: groupAddons } of activeGroups) {
        const total = qtyByGroup.get(group.id) ?? 0;
        if (group.required && total < group.minQty) {
          throw new AddonSelectionError(`Elegí al menos ${group.minQty} en ${group.title}`, {
            groupId: group.id,
            groupTitle: group.title,
          });
        }
        if (total > group.maxQty) {
          throw new AddonSelectionError(`Elegí hasta ${group.maxQty} en ${group.title}`, {
            groupId: group.id,
            groupTitle: group.title,
          });
        }
        for (const addon of groupAddons) {
          const qty = qtyByAddon.get(addon.id);
          if (!qty) continue;
          unitPrice += addon.priceCents * qty;
          optionsSnapshot.push({
            kind: "addon",
            group: group.title,
            name: addon.name,
            quantity: qty,
            includedQty: 0,
            extraPriceCents: addon.priceCents,
          });
        }
      }
    }

    if (itemReq.expectedUnitPriceCents !== undefined && itemReq.expectedUnitPriceCents !== unitPrice) {
      priceChanges.push({
        productId: product.id,
        variantId,
        kind: "price",
        name: itemName,
        oldPriceCents: itemReq.expectedUnitPriceCents,
        newPriceCents: unitPrice,
      });
    }

    rows.push({
      id: generateId(),
      productId: product.id,
      variantId,
      position,
      name: itemName,
      unitPriceCents: unitPrice,
      quantity: itemReq.quantity,
      optionsJson: optionsSnapshot.length > 0 ? JSON.stringify(optionsSnapshot) : null,
      notes: itemReq.notes ?? null,
    });

    subtotalCents += unitPrice * itemReq.quantity;
  }

  return { items: rows, subtotalCents, priceChanges };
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
  allowManualDelivery?: () => Promise<boolean>,
): Promise<DeliveryTerms> {
  const flat: DeliveryTerms = {
    shippingCents: storeSettings.shippingCents,
    minOrderCents: storeSettings.minOrderCents,
    deliveryAddress: null,
    delivery: null,
    deliveryFeePending: false,
  };
  if (req.fulfillment !== "delivery") return flat;

  const location = await delivery.findLocation(restaurant.id);
  if (!deliversByZones(restaurant, location)) {
    return { ...flat, deliveryAddress: req.customer.address ?? req.delivery?.formattedAddress ?? null };
  }

  const address = req.delivery;
  if (!address) throw new DeliveryLocationRequiredError();

  if (isManualDelivery(address)) {
    const allowed = allowManualDelivery ? await allowManualDelivery() : false;
    if (!allowed) throw new ManualAddressNotAllowedError();
    const deliveryAddress = [
      address.formattedAddress,
      address.unit,
      address.betweenStreets ? `Entre ${address.betweenStreets}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      shippingCents: 0,
      minOrderCents: storeSettings.minOrderCents,
      deliveryAddress,
      delivery: null,
      deliveryFeePending: true,
      manualDeliveryDetails: {
        unit: address.unit,
        betweenStreets: address.betweenStreets,
        label: address.label,
      },
    };
  }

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
    deliveryFeePending: false,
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
    allowManualDelivery?: () => Promise<boolean>;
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

  // 3. Products, variants and addons
  const [allProducts, allVariants, addonCtx] = await Promise.all([
    deps.products.list(restaurant.id),
    deps.variants.listByRestaurant(restaurant.id),
    loadAddonContext(deps.addonGroups, restaurant.id, restaurant.plan),
  ]);
  const variantsByProduct = new Map<string, ProductVariantRow[]>();
  for (const row of allVariants) {
    const list = variantsByProduct.get(row.productId) ?? [];
    list.push(row);
    variantsByProduct.set(row.productId, list);
  }

  const priced = priceItems({
    items: req.items,
    productsById: new Map(allProducts.map((p) => [p.id, p])),
    variantsByProduct,
    addons: addonCtx,
    generateId,
  });

  // 4. Delivery terms: the flat price, or the quote of the address's zone (the subtotal decides free
  // shipping, so it goes after pricing)
  const terms = await deliveryTerms(
    deps.delivery,
    restaurant,
    storeSettings,
    req,
    priced.subtotalCents,
    generateId,
    extra.allowManualDelivery,
  );

  // 5. Minimum order check against the subtotal, not the total with shipping; a zone's minimum
  // replaces the store's.
  if (terms.minOrderCents !== null && priced.subtotalCents < terms.minOrderCents) {
    throw new BelowMinimumError();
  }

  // 5b. Coupon validation and server-side discount calculation (spec 28a).
  let evaluatedCoupon: EvaluatedCoupon | null = null;
  const totalsWithoutDiscount = orderTotals({
    subtotalCents: priced.subtotalCents,
    shippingCents: terms.shippingCents,
    tipCents: req.tipCents,
    fulfillment: req.fulfillment,
  });

  if (req.couponCode) {
    if (!deps.coupons) {
      throw new CouponRejectedError("not_found", {
        code: req.couponCode,
        newTotalCents: totalsWithoutDiscount.totalCents,
      });
    }
    const productsById = new Map(allProducts.map((p) => [p.id, p]));
    const couponLines = priced.items.map((item) => ({
      productId: item.productId ?? "",
      categoryId: item.productId ? (productsById.get(item.productId)?.categoryId ?? null) : null,
      subtotalCents: item.unitPriceCents * item.quantity,
    }));
    const couponsSvc = createCouponsService({ coupons: deps.coupons, now, generateId });
    try {
      evaluatedCoupon = await couponsSvc.evaluateForOrder({
        accountId: restaurant.accountId,
        plan: restaurant.plan,
        restaurantId: restaurant.id,
        code: req.couponCode,
        lines: couponLines,
        subtotalCents: priced.subtotalCents,
        phone: req.customer.phone,
      });
    } catch (error) {
      if (error instanceof CouponRejectedError) {
        // The use may have been taken by a concurrent resend of this very order: replay it.
        const raced = await deps.orders.findByToken(restaurant.id, req.clientOrderId);
        if (raced) return { order: raced, resent: true };
        const reason = error.details.reason as ConstructorParameters<typeof CouponRejectedError>[0];
        const minOrderCents =
          typeof error.details.minOrderCents === "number" ? error.details.minOrderCents : null;
        throw new CouponRejectedError(reason, {
          minOrderCents,
          newTotalCents: totalsWithoutDiscount.totalCents,
          code: req.couponCode,
        });
      }
      throw error;
    }
  }

  // 6. Total calculation and expected total check
  const totals = orderTotals({
    subtotalCents: priced.subtotalCents,
    discountCents: evaluatedCoupon?.discountCents ?? 0,
    shippingCents: terms.shippingCents,
    tipCents: req.tipCents,
    fulfillment: req.fulfillment,
  });
  if (req.expectedTotalCents !== totals.totalCents) {
    throw new PriceChangedError("Los precios del pedido cambiaron", priced.priceChanges);
  }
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
  try {
    return await insertOrder(deps.orders, {
      orderId: generateId(),
      restaurantId: restaurant.id,
      clientToken: req.clientOrderId,
      customerId: generateId(),
      customerName: req.customer.name,
      customerPhone: req.customer.phone,
      deliveryAddress: terms.deliveryAddress,
      delivery: terms.delivery,
      deliveryFeePending: terms.deliveryFeePending,
      manualDeliveryDetails: terms.manualDeliveryDetails ?? null,
      fulfillment: req.fulfillment,
      paymentMethod: req.paymentMethod,
      source: extra.source,
      whatsappOptIn: extra.whatsappOptIn,
      whatsappOptInSource: extra.whatsappOptInSource,
      notes: extra.notes,
      splitCashCents: req.splitCashCents,
      cashTenderedCents: req.cashTenderedCents,
      ...totals,
      promoCodeId: evaluatedCoupon?.coupon.id ?? null,
      couponCode: evaluatedCoupon?.coupon.code ?? null,
      couponGuard: evaluatedCoupon
        ? {
            promoCodeId: evaluatedCoupon.coupon.id,
            maxUses: evaluatedCoupon.coupon.maxUses,
            customerPhone: req.customer.phone,
            customerMaxUses: evaluatedCoupon.customerMaxUses,
          }
        : null,
      createdAt: now(),
      items: priced.items,
    });
  } catch (error) {
    if (error instanceof CouponLimitRaceError && evaluatedCoupon && deps.coupons) {
      // The use may have been taken by a concurrent resend of this very order: replay it.
      const raced = await deps.orders.findByToken(restaurant.id, req.clientOrderId);
      if (raced) return { order: raced, resent: true };
      const globalUsed = await deps.coupons.countActiveUses(evaluatedCoupon.coupon.id);
      const reason =
        evaluatedCoupon.coupon.maxUses !== null && globalUsed >= evaluatedCoupon.coupon.maxUses
          ? "exhausted"
          : "customer_limit";
      throw new CouponRejectedError(reason, {
        newTotalCents: totalsWithoutDiscount.totalCents,
        code: evaluatedCoupon.coupon.code,
      });
    }
    throw error;
  }
}

export function createPublicOrdersService({
  restaurants,
  settings,
  orders,
  products,
  variants,
  addonGroups,
  delivery,
  coupons,
  hours,
  placesDailyLimit,
  now = () => new Date(),
  generateId = () => crypto.randomUUID(),
}: PublicOrdersDependencies) {
  return {
    async validateCoupon(slug: string, req: ValidateCouponRequest): Promise<CouponValidationResponse> {
      if (checkSlug(slug)) throw new MenuNotFoundError();
      const restaurant = await restaurants.findBySlug(slug);
      if (!restaurant) throw new MenuNotFoundError();
      if (restaurant.pausedAt) throw new CouponRejectedError("not_found");
      if (!coupons) throw new CouponRejectedError("not_found");

      const [allProducts, allVariants, addonCtx] = await Promise.all([
        products.list(restaurant.id),
        variants.listByRestaurant(restaurant.id),
        loadAddonContext(addonGroups, restaurant.id, restaurant.plan),
      ]);
      const variantsByProduct = new Map<string, ProductVariantRow[]>();
      for (const row of allVariants) {
        const list = variantsByProduct.get(row.productId) ?? [];
        list.push(row);
        variantsByProduct.set(row.productId, list);
      }
      const productsById = new Map(allProducts.map((p) => [p.id, p]));
      const priced = priceItems({
        items: req.items.map((item) => ({ ...item, notes: null })),
        productsById,
        variantsByProduct,
        addons: addonCtx,
        generateId,
      });

      const couponsSvc = createCouponsService({ coupons, now, generateId });
      const evaluated = await couponsSvc.evaluateForOrder({
        accountId: restaurant.accountId,
        plan: restaurant.plan,
        restaurantId: restaurant.id,
        code: req.code,
        lines: priced.items.map((item) => ({
          productId: item.productId ?? "",
          categoryId: item.productId ? (productsById.get(item.productId)?.categoryId ?? null) : null,
          subtotalCents: item.unitPriceCents * item.quantity,
        })),
        subtotalCents: priced.subtotalCents,
        phone: req.phone,
      });
      return couponsSvc.toValidationResponse(evaluated);
    },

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

      // 4c. Monthly cap of online orders of the plan (spec 25). Manual orders never count nor get blocked.
      const maxMonthlyOrders = planLimitsFor(restaurant.plan).maxMonthlyOrders;
      if (maxMonthlyOrders !== null) {
        const used = await orders.countOnlineSince(restaurant.id, new Date(localMonthStartMs(now().getTime())));
        if (used >= maxMonthlyOrders) throw new OrderLimitReachedError();
      }

      // 5. Phone throttle: at most 3 orders in 10 minutes
      const since = new Date(now().getTime() - ORDER_THROTTLE.windowMs);
      const recentCount = await orders.countRecentByPhone(restaurant.id, req.customer.phone, since);
      if (recentCount >= ORDER_THROTTLE.maxOrders) {
        throw new TooManyOrdersError();
      }

      // 6-12. Offered options, prices from the database, delivery terms, minimum, totals and insert.
      const { order, resent } = await writeOrder(
        { orders, products, variants, addonGroups, delivery, coupons },
        restaurant,
        storeSettings,
        req,
        {
          source: "web",
          notes: null,
          whatsappOptIn: true,
          whatsappOptInSource: "web",
          allowManualDelivery: placesDailyLimit ? () => placesDailyLimit.isLimitReached(restaurant.slug) : undefined,
        },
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
    variants: createVariantsRepository(db),
    addonGroups: createAddonGroupsRepository(db),
    delivery: createDeliveryRepository(db),
    coupons: createCouponsRepository(db),
    hours: createHoursRepository(db),
    placesDailyLimit: placesDailyLimiterFor(db),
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
  variants,
  addonGroups,
  delivery,
  coupons,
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
  ): Promise<{ preview: OrderEditPreview; write: ReplaceOrderItemsData; couponRemovedMinCents: number | null }> {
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
      line.productId
        ? [
            {
              productId: line.productId,
              variantId: line.variantId ?? null,
              quantity: line.quantity,
              addons: line.addons ?? [],
              notes: line.notes ?? null,
            },
          ]
        : [],
    );
    let pricedNew: InsertOrderData["items"] = [];
    if (newRequests.length > 0) {
      const [allProducts, allVariants, addonCtx] = await Promise.all([
        products.list(restaurantId),
        variants.listByRestaurant(restaurantId),
        loadAddonContext(addonGroups, restaurantId, restaurant.plan),
      ]);
      const variantsByProduct = new Map<string, ProductVariantRow[]>();
      for (const row of allVariants) {
        const list = variantsByProduct.get(row.productId) ?? [];
        list.push(row);
        variantsByProduct.set(row.productId, list);
      }
      pricedNew = priceItems({
        items: newRequests,
        productsById: new Map(allProducts.map((p) => [p.id, p])),
        variantsByProduct,
        addons: addonCtx,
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
          variantId: item.variantId,
          position,
          name: item.name,
          unitPriceCents: item.unitPriceCents,
          quantity: line.quantity,
          optionsJson: item.options && item.options.length > 0 ? JSON.stringify(item.options) : null,
          notes: item.notes,
        });
      } else {
        const priced = pricedNew[nextNew++]!;
        items.push({ ...priced, position });
      }
    }
    const subtotalCents = items.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);

    // Shipping: an explicit fee from the employee confirms any pending fee; otherwise a zones store
    // quotes the saved point again (free shipping depends on the subtotal) or keeps the stored amount.
    let shippingCents = current.fulfillment === "delivery" ? current.shippingCents : 0;
    let deliveryFeePending = current.deliveryFeePending;
    let minOrderCents = storeSettings.minOrderCents;
    const point = current.deliveryLocation;
    if (current.fulfillment === "delivery" && input.shippingCents !== undefined) {
      shippingCents = input.shippingCents;
      deliveryFeePending = false;
    } else if (current.fulfillment === "delivery" && point) {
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

    // Spec 28a: recalculate existing coupon on edited items. Only eligible products and min order are checked;
    // expiry, limits and plan are NOT re-checked because the use was already taken.
    let discountCents = 0;
    let nextPromoCodeId: string | null = current.promoCodeId ?? null;
    let nextCouponCode: string | null = current.couponCode ?? null;
    let couponRemoved: OrderEditCouponRemoved | null = null;
    let couponRemovedMinCents: number | null = null;

    if (current.promoCodeId && coupons) {
      const coupon = await coupons.findById(restaurant.accountId, current.promoCodeId);
      if (coupon) {
        const displayCode = current.couponCode ?? coupon.code;
        if (coupon.minOrderCents !== null && subtotalCents < coupon.minOrderCents) {
          couponRemoved = {
            code: displayCode,
            reason: "below_minimum",
            message: couponRejectMessage("below_minimum", coupon.minOrderCents),
          };
          couponRemovedMinCents = coupon.minOrderCents;
          nextPromoCodeId = null;
          nextCouponCode = null;
          discountCents = 0;
        } else {
          let targetProductIds: string[] = [];
          let targetCategoryIds: string[] = [];
          let productsById = new Map<string, ProductRow>();
          if (coupon.scope === "items") {
            const [allTargets, allProds] = await Promise.all([
              coupons.listTargetsByCoupon(coupon.id),
              products.list(restaurantId),
            ]);
            const localeTargets = allTargets.filter((t) => t.restaurantId === restaurantId);
            targetProductIds = localeTargets.map((t) => t.productId).filter((id): id is string => id !== null);
            targetCategoryIds = localeTargets.map((t) => t.categoryId).filter((id): id is string => id !== null);
            productsById = new Map(allProds.map((p) => [p.id, p]));
          }
          const calc = couponDiscount({
            coupon: {
              kind: coupon.kind as CouponKind,
              value: coupon.value,
              capCents: coupon.capCents,
              scope: coupon.scope as CouponScope,
              targetProductIds,
              targetCategoryIds,
            },
            lines: items.map((item) => ({
              productId: item.productId,
              categoryId: item.productId ? (productsById.get(item.productId)?.categoryId ?? null) : null,
              subtotalCents: item.unitPriceCents * item.quantity,
            })),
          });
          if (coupon.scope === "items" && calc.eligibleCents <= 0) {
            couponRemoved = {
              code: displayCode,
              reason: "no_items",
              message: couponRejectMessage("no_items"),
            };
            nextPromoCodeId = null;
            nextCouponCode = null;
            discountCents = 0;
          } else {
            discountCents = calc.discountCents;
          }
        }
      } else {
        discountCents = Math.min(current.discountCents, subtotalCents);
      }
    } else if (current.discountCents > 0) {
      discountCents = Math.min(current.discountCents, subtotalCents);
    }

    const totals = orderTotals({
      subtotalCents,
      discountCents,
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
      discountCents: totals.discountCents,
      promoCodeId: nextPromoCodeId,
      couponCode: nextCouponCode,
      deliveryFeePending,
      totalCents: totals.totalCents,
      splitCashCents,
      cashTenderedCents,
      splitIncomes,
    };
    return {
      preview: {
        subtotalCents,
        shippingCents: totals.shippingCents,
        discountCents: totals.discountCents,
        couponCode: nextCouponCode,
        couponRemoved,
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
      couponRemovedMinCents,
    };
  }

  return {
    async validateCoupon(restaurantId: string, req: ValidateCouponRequest): Promise<CouponValidationResponse> {
      const restaurant = await restaurants.findById(restaurantId);
      if (!restaurant) throw new RestaurantNotFoundError();
      if (!coupons) throw new CouponRejectedError("not_found");

      const [allProducts, allVariants, addonCtx] = await Promise.all([
        products.list(restaurant.id),
        variants.listByRestaurant(restaurant.id),
        loadAddonContext(addonGroups, restaurant.id, restaurant.plan),
      ]);
      const variantsByProduct = new Map<string, ProductVariantRow[]>();
      for (const row of allVariants) {
        const list = variantsByProduct.get(row.productId) ?? [];
        list.push(row);
        variantsByProduct.set(row.productId, list);
      }
      const productsById = new Map(allProducts.map((p) => [p.id, p]));
      const priced = priceItems({
        items: req.items.map((item) => ({ ...item, notes: null })),
        productsById,
        variantsByProduct,
        addons: addonCtx,
        generateId,
      });

      const couponsSvc = createCouponsService({ coupons, now, generateId });
      const evaluated = await couponsSvc.evaluateForOrder({
        accountId: restaurant.accountId,
        plan: restaurant.plan,
        restaurantId: restaurant.id,
        code: req.code,
        lines: priced.items.map((item) => ({
          productId: item.productId ?? "",
          categoryId: item.productId ? (productsById.get(item.productId)?.categoryId ?? null) : null,
          subtotalCents: item.unitPriceCents * item.quantity,
        })),
        subtotalCents: priced.subtotalCents,
        phone: req.phone,
      });
      return couponsSvc.toValidationResponse(evaluated);
    },

    /** Change 22: the totals and cash moves an edit of the products would make, without writing. */
    async previewItems(restaurantId: string, member: { memberId: string }, orderId: string, input: EditOrderItemsInput) {
      return (await computeEdit(restaurantId, member, orderId, input)).preview;
    },

    /** Change 22: saves the edited products (and adjusts the open cash of a paid split order). */
    async editItems(restaurantId: string, member: { memberId: string }, orderId: string, input: EditOrderItemsInput) {
      const { preview, write, couponRemovedMinCents } = await computeEdit(restaurantId, member, orderId, input);
      if (preview.couponRemoved && !input.removeCoupon) {
        throw new CouponNoLongerAppliesError(
          preview.couponRemoved.code,
          preview.couponRemoved.reason,
          couponRemovedMinCents,
        );
      }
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
        { orders, products, variants, addonGroups, delivery, coupons },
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
        discountCents: current.discountCents,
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
    variants: createVariantsRepository(db),
    addonGroups: createAddonGroupsRepository(db),
    delivery: createDeliveryRepository(db),
    coupons: createCouponsRepository(db),
    members: createMembersRepository(db),
    cash: createCashRepository(db),
  });
}
