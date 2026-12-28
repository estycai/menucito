import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  ADDRESS_LABEL_TEXT,
  CART_MESSAGES,
  FULFILLMENT_LABELS,
  MAX_LINE_QUANTITY,
  ORDER_ADDRESS_MAX_LENGTH,
  ORDER_LIMIT_MESSAGES,
  ORDER_NAME_MAX_LENGTH,
  PAYMENT_LABELS,
  TIP_PERCENTAGES,
  cartTotalCents,
  cartWhatsappText,
  describePriceChange,
  formatArs,
  formatOrderItemName,
  isManualDelivery,
  lineTotalCents,
  orderTotals,
  tipFromPercent,
  whatsappManualUrl,
  type CartLine,
  type CouponRejectReason,
  type DeliveryMode,
  type Fulfillment,
  type HoursSlot,
  type LatLng,
  type OrderDelivery,
  type PaymentMethod,
  type PriceChangeDetail,
  type PublicAddonGroup,
  type PublicMenu,
  type PublicMenuPaymentMethod,
} from "@menucito/shared";
import { browserStorage } from "../lib/cart-store";
import { toCatalog, type CatalogProduct } from "../lib/catalog";
import { addressLines, deliveryPricing, type QuoteState } from "../lib/delivery-address";
import { buildOrderRequest } from "../lib/order-api";
import {
  EMPTY_ORDER_FORM,
  cashPartCents,
  getFormErrors,
  minOrderShortfallCents,
  offeredFulfillments,
  pesosInputCents,
  readOrderForm,
  writeOrderForm,
  type OrderFormField,
  type OrderFormValues,
} from "../lib/order-form";
import { useCart } from "../lib/use-cart";
import { useCoupon, type CouponControl } from "../lib/use-coupon";
import { useDeliveryQuote } from "../lib/use-delivery-quote";
import { useOrderSubmit, type CouponRejectedInfo } from "../lib/use-order-submit";
import { orderHoursNotice } from "../lib/store-hours";
import { tipAllowed as tipAllowedFor, tipCentsFor, tipOtherError, type TipChoice } from "../lib/tip";
import { AddressDialog } from "./AddressDialog";
import { CopyButton } from "./CopyButton";
import { CoverageDialog } from "./CoverageDialog";
import { OrderConfirmation } from "./OrderConfirmation";
import { Stepper } from "./Stepper";

interface OrderDetailProps {
  slug: string;
  delivery: boolean;
  takeaway: boolean;
  products: CatalogProduct[];
  addonGroups: PublicAddonGroup[];
  acceptingOrders: boolean;
  hours: HoursSlot[];
  acceptOrdersOutsideHours: boolean;
  minOrderCents: number | null;
  shippingCents: number;
  deliveryMode: DeliveryMode;
  location: LatLng | null;
  paymentMethods: PublicMenuPaymentMethod[];
  apiUrl: string;
  /** Store name, for the WhatsApp fallback message. */
  storeName: string;
  /** Store WhatsApp digits for the fallback, or `null` when unknown. */
  whatsapp: string | null;
  /** The store used up its online orders of the month (spec 25): the cart goes by WhatsApp. */
  ordersLimitReached: boolean;
  /** True when the plan includes coupons and the locale has at least one active coupon (spec 28a). */
  hasCoupons: boolean;
}

/** The store rules the page works with: the server-rendered ones, replaced by a fresh menu after a conflict. */
interface LiveStore {
  delivery: boolean;
  takeaway: boolean;
  products: CatalogProduct[];
  addonGroups: PublicAddonGroup[];
  acceptingOrders: boolean;
  hours: HoursSlot[];
  acceptOrdersOutsideHours: boolean;
  minOrderCents: number | null;
  shippingCents: number;
  deliveryMode: DeliveryMode;
  location: LatLng | null;
  paymentMethods: PublicMenuPaymentMethod[];
  hasCoupons: boolean;
}

function liveStoreFromMenu(menu: PublicMenu): LiveStore {
  const { restaurant } = menu;
  return {
    delivery: restaurant.delivery,
    takeaway: restaurant.takeaway,
    products: toCatalog(menu),
    addonGroups: restaurant.addonGroups,
    acceptingOrders: restaurant.acceptingOrders,
    hours: restaurant.hours,
    acceptOrdersOutsideHours: restaurant.acceptOrdersOutsideHours,
    minOrderCents: restaurant.minOrderCents,
    shippingCents: restaurant.shippingCents,
    deliveryMode: restaurant.deliveryMode,
    location: restaurant.location,
    paymentMethods: restaurant.paymentMethods,
    hasCoupons: menu.hasCoupons ?? false,
  };
}

const PHONE_HELP_ID = "order-phone-help";
const TIP_OTHER_ID = "order-tip-other";
const TIP_OTHER_HELP_ID = "order-tip-other-help";

const FIELD_IDS: Record<OrderFormField, string> = {
  name: "order-name",
  phone: "order-phone",
  fulfillment: "order-fulfillment",
  address: "order-address",
  payment: "order-payment",
  splitCash: "order-split-cash",
  cashTendered: "order-cash-tendered",
};

/** Order review, store policy validation, and submission with WhatsApp handoff. */
export function OrderDetail({ slug, apiUrl, storeName, whatsapp, ordersLimitReached, ...initialStore }: OrderDetailProps) {
  const [live, setLive] = useState<LiveStore>(initialStore);
  const [limitReached, setLimitReached] = useState(ordersLimitReached);
  const {
    delivery,
    takeaway,
    products,
    addonGroups,
    acceptingOrders,
    hours,
    acceptOrdersOutsideHours,
    minOrderCents,
    shippingCents,
    deliveryMode,
    location,
    paymentMethods,
    hasCoupons,
  } = live;
  // `zones`: the diner picks a geocoded address and the API quotes it; `flat`: a typed address.
  const storeLocation = deliveryMode === "zones" ? location : null;
  const { state, store } = useCart(slug, initialStore.products, initialStore.addonGroups);
  const priced = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);
  const addonsById = useMemo(
    () => new Map(addonGroups.flatMap((g) => g.addons).map((a) => [a.id, a])),
    [addonGroups],
  );
  const offered = useMemo(() => offeredFulfillments({ delivery, takeaway }), [delivery, takeaway]);
  const offeredMethods = useMemo(() => paymentMethods.map((p) => p.method), [paymentMethods]);
  const transferMethod = useMemo(() => paymentMethods.find((p) => p.method === "transfer"), [paymentMethods]);

  const regionRef = useRef<HTMLDivElement>(null);
  const emptyRef = useRef<HTMLDivElement>(null);
  const hadLines = useRef(false);

  const [values, setValues] = useState<OrderFormValues>(EMPTY_ORDER_FORM);
  const [restored, setRestored] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<OrderFormField>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  // Never persisted: the diner chooses the address on every visit.
  const [deliveryAddress, setDeliveryAddress] = useState<OrderDelivery | null>(null);
  const [addressOpen, setAddressOpen] = useState(false);
  const [coverageOpen, setCoverageOpen] = useState(false);
  // Tip selection is never persisted: every order starts without one (scenario 35).
  const [tipChoice, setTipChoice] = useState<TipChoice>(null);
  const [tipOther, setTipOther] = useState("");
  // Coupon of this order: typed, linked with `?cupon=` or saved for this store (spec 28a).
  const coupon = useCoupon({ slug, apiUrl, ready: state.ready, lines: state.lines, phone: values.phone });
  // A linked coupon shows the field even when none is active, so the diner learns why it does not work.
  const couponVisible = hasCoupons || coupon.fromLink || coupon.applied !== null;
  // The clock the opening hours are checked against, refreshed so an open page follows the hours.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // Read the remembered form after hydration. Single available choices are preselected.
  useEffect(() => {
    const saved = readOrderForm(browserStorage(), slug, offered, offeredMethods);
    setValues({
      ...saved,
      fulfillment: offered.length === 1 ? (offered[0] ?? "") : saved.fulfillment,
      payment: offeredMethods.length === 1 ? (offeredMethods[0] ?? "") : saved.payment,
    });
    setRestored(true);
  }, [slug, offered, offeredMethods]);

  useEffect(() => {
    if (restored) writeOrderForm(browserStorage(), slug, values);
  }, [restored, slug, values]);

  // A tip only exists on delivery paid by transfer: switching away clears it (scenario 36).
  const tipVisible = tipAllowedFor(values.fulfillment, values.payment);
  useEffect(() => {
    if (!tipVisible) {
      setTipChoice(null);
      setTipOther("");
    }
  }, [tipVisible]);

  // Removing the last line unmounts the list; keep keyboard focus inside the page.
  useEffect(() => {
    if (state.lines.length > 0) hadLines.current = true;
    else if (hadLines.current) emptyRef.current?.focus();
  }, [state.lines.length]);

  const change = (patch: Partial<OrderFormValues>) => setValues((current) => ({ ...current, ...patch }));
  const touch = (field: OrderFormField) => setTouched((current) => new Set(current).add(field));

  /** Clears a choice the store no longer accepts, in the form and in the remembered copy. */
  const resetChoice = (field: "payment" | "fulfillment") => {
    const next = { ...values, [field]: "" };
    // Not redundant with the persist effect: the fresh menu changes `offered`/`offeredMethods`, so the
    // restore effect runs first in the same commit and would read the old choice back from storage.
    writeOrderForm(browserStorage(), slug, next);
    setValues(next);
    touch(field);
  };

  const orderSubmit = useOrderSubmit({
    slug,
    apiUrl,
    cart: store,
    onMenu: (menu) => {
      setLive(liveStoreFromMenu(menu));
      if (menu.ordersLimitReached) setLimitReached(true);
    },
    onOrderLimit: () => setLimitReached(true),
    onPaused: () => setLive((current) => ({ ...current, acceptingOrders: false })),
    onChoiceRejected: resetChoice,
    onOutOfCoverage: () => {
      setCoverageOpen(true);
      retryQuote();
    },
  });
  const { submitting, submitError, successOrder, menuRefreshed } = orderSubmit;

  const subtotalCents = cartTotalCents(state.lines, priced, addonGroups);
  const zonesDelivery = storeLocation !== null && values.fulfillment === "delivery";
  const manualZonesDelivery = zonesDelivery && deliveryAddress !== null && isManualDelivery(deliveryAddress);
  const { quote, retry: retryQuote } = useDeliveryQuote({
    apiUrl,
    slug,
    point: deliveryAddress && !isManualDelivery(deliveryAddress) ? deliveryAddress : null,
    subtotalCents,
    enabled: zonesDelivery && !manualZonesDelivery,
  });

  if (successOrder) return <OrderConfirmation response={successOrder} />;

  if (!state.ready) return <p class="order-status">Cargando tu pedido…</p>;

  if (state.lines.length === 0) {
    return (
      <div class="order-empty" ref={emptyRef} tabIndex={-1}>
        {state.notice && <Notice onDismiss={() => store.dismissNotice()} />}
        <p class="order-status">Tu pedido está vacío.</p>
        <a class="primary-button" href={`/${slug}`}>
          Volver al menú
        </a>
      </div>
    );
  }

  const pricing = deliveryPricing(storeLocation !== null, quote, { shippingCents, minOrderCents });
  const tipCents = tipVisible ? tipCentsFor(tipChoice, tipOther, subtotalCents) : 0;
  const tipError = tipChoice === "other" ? tipOtherError(tipOther) : undefined;
  const discountCents = coupon.applied?.discountCents ?? 0;
  const totals = orderTotals({
    subtotalCents,
    discountCents,
    shippingCents: pricing.shippingCents,
    tipCents,
    // Until a fulfillment is picked, the total is shown without shipping.
    fulfillment: values.fulfillment === "delivery" ? "delivery" : "takeaway",
  });
  const errors = getFormErrors(
    values,
    offered,
    offeredMethods,
    storeLocation ? { address: deliveryAddress } : undefined,
    { totalCents: totals.totalCents, tipCents: totals.tipCents },
  );
  const visibleError = (field: OrderFormField) => (submitted || touched.has(field) ? errors[field] : undefined);
  const describedBy = (field: OrderFormField) => (visibleError(field) ? `${FIELD_IDS[field]}-error` : undefined);

  // Live change and transfer part of the chosen payment method.
  const splitCents = pesosInputCents(values.splitCash);
  const tenderedCents = pesosInputCents(values.cashTendered);
  const cashDueCents = cashPartCents(values, totals.totalCents);
  const changeCents =
    typeof tenderedCents === "number" && cashDueCents !== null && tenderedCents >= cashDueCents
      ? tenderedCents - cashDueCents
      : null;
  const splitTransferCents =
    values.payment === "split" && typeof splitCents === "number" && splitCents < totals.totalCents
      ? totals.totalCents - splitCents
      : null;
  // A zone's minimum only applies to deliveries.
  const effectiveMinCents = values.fulfillment === "delivery" ? pricing.minOrderCents : minOrderCents;
  const shortfall = minOrderShortfallCents(totals.subtotalCents, effectiveMinCents);
  const isBelowMinOrder = shortfall !== null;
  // Out of coverage the button only looks disabled: tapping it explains why (and offers a way out).
  const outOfCoverage = zonesDelivery && !manualZonesDelivery && pricing.covered === false;
  const quoting = zonesDelivery && !manualZonesDelivery && deliveryAddress !== null && quote.status === "loading";
  // Pausing takes priority: while paused, the hours notice is not shown.
  const hoursNotice = orderHoursNotice({ slots: hours, acceptOrdersOutsideHours }, now, values.fulfillment);
  const closed = acceptingOrders && !hoursNotice.canOrder;

  const submit = (event: Event) => {
    event.preventDefault();
    if (orderSubmit.isSending()) return;
    setSubmitted(true);
    orderSubmit.clearError();

    const firstInvalid = (Object.keys(FIELD_IDS) as OrderFormField[]).find((field) => errors[field]);
    if (firstInvalid) {
      document.getElementById(FIELD_IDS[firstInvalid])?.focus();
      return;
    }

    if (tipError) {
      document.getElementById(TIP_OTHER_ID)?.focus();
      return;
    }

    if (outOfCoverage) {
      setCoverageOpen(true);
      return;
    }
    if (zonesDelivery && !manualZonesDelivery && quote.status === "error") {
      retryQuote();
      return;
    }
    if (!acceptingOrders || closed || isBelowMinOrder || quoting || coupon.pending) return;

    const geocoded = zonesDelivery ? deliveryAddress : null;
    void orderSubmit.send((clientOrderId) =>
      buildOrderRequest(values, state.lines, clientOrderId, totals.totalCents, geocoded, tipCents, coupon.applied?.code ?? null),
    );
  };

  const sendWithoutCoupon = () => {
    const geocoded = zonesDelivery ? deliveryAddress : null;
    const totalWithoutCoupon =
      orderSubmit.couponRejected?.newTotalCents ??
      orderTotals({
        subtotalCents,
        discountCents: 0,
        shippingCents: pricing.shippingCents,
        tipCents,
        fulfillment: values.fulfillment === "delivery" ? "delivery" : "takeaway",
      }).totalCents;
    coupon.remove();
    orderSubmit.dismissCouponRejected();
    void orderSubmit.send((clientOrderId) =>
      buildOrderRequest(values, state.lines, clientOrderId, totalWithoutCoupon, geocoded, tipCents, null),
    );
  };

  return (
    <div class="order" ref={regionRef} tabIndex={-1}>
      {!acceptingOrders && (
        <aside class="pause-banner" role="status">
          Este local no está recibiendo pedidos por ahora. <a href={`/${slug}`}>Podés ver el menú</a>.
        </aside>
      )}
      {acceptingOrders && hoursNotice.text && (
        <aside class="pause-banner" role="status">
          {hoursNotice.text}
        </aside>
      )}

      {orderSubmit.priceChanges.length > 0 && (
        <PriceChangesDialog
          changes={orderSubmit.priceChanges}
          onClose={() => {
            store.dismissNotice();
            orderSubmit.dismissMenuRefreshed();
          }}
        />
      )}

      {orderSubmit.couponRejected && (
        <CouponRejectedDialog
          info={orderSubmit.couponRejected}
          oldTotalCents={totals.totalCents}
          newTotalCents={
            orderSubmit.couponRejected.newTotalCents ??
            orderTotals({
              subtotalCents,
              discountCents: 0,
              shippingCents: pricing.shippingCents,
              tipCents,
              fulfillment: values.fulfillment === "delivery" ? "delivery" : "takeaway",
            }).totalCents
          }
          onSendWithout={sendWithoutCoupon}
          onBack={() => {
            coupon.remove();
            orderSubmit.dismissCouponRejected();
          }}
        />
      )}

      {(state.notice || (menuRefreshed && orderSubmit.priceChanges.length === 0)) && (
        <Notice
          onDismiss={() => {
            store.dismissNotice();
            orderSubmit.dismissMenuRefreshed();
          }}
        />
      )}

      <ul class="order-lines">
        {state.lines.map((line) => {
          const product = priced.get(line.productId);
          if (!product) return null;
          const variant = line.variantId ? product.variants.find((v) => v.id === line.variantId) : undefined;
          const lineName = formatOrderItemName(product.name, variant?.name);
          const addonLines = (line.addons ?? []).flatMap((sel) => {
            const addon = addonsById.get(sel.addonId);
            if (!addon) return [];
            const total = addon.priceCents * sel.quantity;
            const qtyPrefix = sel.quantity > 1 ? `${sel.quantity}× ` : "";
            const priceSuffix = total > 0 ? ` ${formatArs(total)}` : "";
            return [`+ ${qtyPrefix}${addon.name}${priceSuffix}`];
          });
          return (
            <li class="order-line" key={line.key}>
              <div class="order-line-main">
                <h3 class="order-line-name">{lineName}</h3>
                {addonLines.length > 0 && (
                  <ul class="order-line-changes">
                    {addonLines.map((text) => (
                      <li key={text}>{text}</li>
                    ))}
                  </ul>
                )}
                {line.notes && (
                  <p class="order-line-changes" style={{ margin: "4px 0 0", fontSize: "0.85rem", opacity: 0.75 }}>
                    {line.notes}
                  </p>
                )}
              </div>
              <div class="order-line-controls">
                <Stepper
                  name={lineName}
                  value={line.quantity}
                  min={1}
                  max={MAX_LINE_QUANTITY}
                  onChange={(value) => store.setQuantity(line.key, value)}
                />
                <span class="order-line-total" aria-live="polite" aria-atomic="true">
                  {formatArs(lineTotalCents(product, line.variantId, line.quantity, line.addons, addonGroups))}
                </span>
                <button
                  type="button"
                  class="text-button"
                  aria-label={`Quitar ${lineName} del pedido`}
                  onClick={() => {
                    store.remove(line.key);
                    regionRef.current?.focus();
                  }}
                >
                  Quitar
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {couponVisible && (
        <CouponField coupon={coupon} />
      )}

      <dl class="order-breakdown">
        <div class="order-breakdown-row">
          <dt>Productos</dt>
          <dd>{formatArs(totals.subtotalCents)}</dd>
        </div>
        {totals.discountCents > 0 && (
          <div class="order-breakdown-row">
            <dt>Descuento{coupon.applied ? ` (${coupon.applied.code})` : ""}</dt>
            <dd>−{formatArs(totals.discountCents)}</dd>
          </div>
        )}
        {values.fulfillment === "delivery" &&
          (manualZonesDelivery ? (
            <div class="order-breakdown-row">
              <dt>Envío</dt>
              <dd>A confirmar</dd>
            </div>
          ) : zonesDelivery && pricing.covered !== true ? (
            <div class="order-breakdown-row">
              <dt>Envío</dt>
              <dd>{pendingShippingText(deliveryAddress !== null, quote)}</dd>
            </div>
          ) : pricing.shippingCents > 0 ? (
            <div class="order-breakdown-row">
              <dt>Envío</dt>
              <dd>{formatArs(pricing.shippingCents)}</dd>
            </div>
          ) : (
            <div class="order-breakdown-row">
              <dt>Envío gratis</dt>
            </div>
          ))}
        {totals.tipCents > 0 && (
          <div class="order-breakdown-row">
            <dt>Propina</dt>
            <dd>{formatArs(totals.tipCents)}</dd>
          </div>
        )}
        <div class="order-breakdown-total">
          <dt>Total</dt>
          <dd aria-live="polite" aria-atomic="true">
            <strong>{formatArs(totals.totalCents)}</strong>
          </dd>
        </div>
      </dl>

      <form class="order-form" noValidate onSubmit={submit}>
        <h2 class="order-form-title">Tus datos</h2>

        <div class="field">
          <label for={FIELD_IDS.name}>Tu nombre</label>
          <input
            id={FIELD_IDS.name}
            type="text"
            autoComplete="name"
            maxLength={ORDER_NAME_MAX_LENGTH}
            value={values.name}
            required
            aria-required="true"
            aria-invalid={visibleError("name") ? "true" : undefined}
            aria-describedby={describedBy("name")}
            onInput={(event) => change({ name: event.currentTarget.value })}
            onBlur={() => touch("name")}
          />
          <FieldError id={`${FIELD_IDS.name}-error`} message={visibleError("name")} />
        </div>

        <div class="field">
          <label for={FIELD_IDS.phone}>Tu teléfono</label>
          <input
            id={FIELD_IDS.phone}
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            maxLength={30}
            value={values.phone}
            required
            aria-required="true"
            aria-invalid={visibleError("phone") ? "true" : undefined}
            aria-describedby={[PHONE_HELP_ID, describedBy("phone")].filter(Boolean).join(" ")}
            onInput={(event) => change({ phone: event.currentTarget.value })}
            onBlur={() => touch("phone")}
          />
          <p class="field-help" id={PHONE_HELP_ID}>
            Usá un número de WhatsApp de Argentina, con código de área
          </p>
          <FieldError id={`${FIELD_IDS.phone}-error`} message={visibleError("phone")} />
        </div>

        {offered.length === 1 ? (
          <p class="field-fixed">
            Entrega: <strong>{FULFILLMENT_LABELS[offered[0] as Fulfillment]}</strong>
          </p>
        ) : (
          <fieldset
            class="field"
            id={FIELD_IDS.fulfillment}
            tabIndex={-1}
            aria-describedby={describedBy("fulfillment")}
          >
            <legend>Retiro o envío</legend>
            <div class="choices">
              {offered.map((option) => (
                <label class="choice" key={option}>
                  <input
                    type="radio"
                    name="fulfillment"
                    value={option}
                    checked={values.fulfillment === option}
                    onChange={() => {
                      change({ fulfillment: option });
                      touch("fulfillment");
                    }}
                  />
                  <span>{FULFILLMENT_LABELS[option]}</span>
                </label>
              ))}
            </div>
            <FieldError id={`${FIELD_IDS.fulfillment}-error`} message={visibleError("fulfillment")} />
          </fieldset>
        )}

        {values.fulfillment === "delivery" && storeLocation && (
          <DeliveryAddressField
            address={deliveryAddress}
            quote={quote}
            error={visibleError("address")}
            onEdit={() => setAddressOpen(true)}
            onRetryQuote={retryQuote}
          />
        )}

        {values.fulfillment === "delivery" && !storeLocation && (
          <div class="field">
            <label for={FIELD_IDS.address}>Dirección</label>
            <input
              id={FIELD_IDS.address}
              type="text"
              autoComplete="street-address"
              maxLength={ORDER_ADDRESS_MAX_LENGTH}
              value={values.address}
              required
              aria-required="true"
              aria-invalid={visibleError("address") ? "true" : undefined}
              aria-describedby={describedBy("address")}
              onInput={(event) => change({ address: event.currentTarget.value })}
              onBlur={() => touch("address")}
            />
            <FieldError id={`${FIELD_IDS.address}-error`} message={visibleError("address")} />
          </div>
        )}

        {offeredMethods.length === 1 ? (
          <p class="field-fixed">
            Forma de pago: <strong>{PAYMENT_LABELS[offeredMethods[0] as PaymentMethod]}</strong>
          </p>
        ) : (
          <fieldset class="field" id={FIELD_IDS.payment} tabIndex={-1} aria-describedby={describedBy("payment")}>
            <legend>Forma de pago</legend>
            <div class="choices">
              {offeredMethods.map((method) => (
                <label class="choice" key={method}>
                  <input
                    type="radio"
                    name="payment"
                    value={method}
                    checked={values.payment === method}
                    onChange={() => {
                      change({ payment: method });
                      touch("payment");
                    }}
                  />
                  <span>{PAYMENT_LABELS[method]}</span>
                </label>
              ))}
            </div>
            <FieldError id={`${FIELD_IDS.payment}-error`} message={visibleError("payment")} />
          </fieldset>
        )}

        {(values.payment === "cash" || values.payment === "split") && (
          <div class="order-cash-fields">
            {values.payment === "split" && (
              <div class="field">
                <label for={FIELD_IDS.splitCash}>Pagás en efectivo</label>
                <input
                  id={FIELD_IDS.splitCash}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="$"
                  value={values.splitCash}
                  required
                  aria-required="true"
                  aria-invalid={visibleError("splitCash") ? "true" : undefined}
                  aria-describedby={describedBy("splitCash")}
                  onInput={(event) => change({ splitCash: event.currentTarget.value })}
                  onBlur={() => touch("splitCash")}
                />
                <FieldError id={`${FIELD_IDS.splitCash}-error`} message={visibleError("splitCash")} />
              </div>
            )}

            <div class="field">
              <label for={FIELD_IDS.cashTendered}>
                ¿Con cuánto abonás?{" "}
                <span class="tip-optional">{values.payment === "split" ? "(opcional)" : "(opcional si pagás justo)"}</span>
              </label>
              <input
                id={FIELD_IDS.cashTendered}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                placeholder="$"
                value={values.cashTendered}
                aria-invalid={visibleError("cashTendered") ? "true" : undefined}
                aria-describedby={describedBy("cashTendered")}
                onInput={(event) => change({ cashTendered: event.currentTarget.value })}
                onBlur={() => touch("cashTendered")}
              />
              <FieldError id={`${FIELD_IDS.cashTendered}-error`} message={visibleError("cashTendered")} />
            </div>

            {changeCents !== null && changeCents > 0 && (
              <p class="order-change">
                Vuelto: <strong>{formatArs(changeCents)}</strong>
              </p>
            )}
            {values.payment === "split" && splitTransferCents !== null && (
              <p class="order-split-transfer">
                Por transferencia: <strong>{formatArs(splitTransferCents)}</strong>
              </p>
            )}
          </div>
        )}

        {(values.payment === "transfer" || values.payment === "split") && (
          <div class="order-transfer-box">
            {transferMethod && (transferMethod.alias || transferMethod.holderName) ? (
              <>
                <p>Transferí a:</p>
                {transferMethod.alias && (
                  <p class="transfer-alias">
                    <span>
                      Alias: <strong>{transferMethod.alias}</strong>
                    </span>
                    <CopyButton text={transferMethod.alias} label="Copiar alias" />
                  </p>
                )}
                {transferMethod.holderName && (
                  <p>
                    Titular: <strong>{transferMethod.holderName}</strong>
                  </p>
                )}
              </>
            ) : (
              <p>El local te pasa los datos por WhatsApp</p>
            )}
          </div>
        )}

        {tipVisible && (
          <fieldset class="field tip-field">
            <legend>
              Propina para el repartidor <span class="tip-optional">(opcional)</span>
            </legend>
            <div class="tip-options">
              {TIP_PERCENTAGES.map((percent) => {
                const selected = tipChoice === percent;
                return (
                  <button
                    key={percent}
                    type="button"
                    class={`tip-option${selected ? " tip-option-selected" : ""}`}
                    aria-pressed={selected}
                    onClick={() => {
                      setTipChoice(selected ? null : percent);
                      setTipOther("");
                    }}
                  >
                    <span class="tip-option-percent">{percent}%</span>
                    <span class="tip-option-amount">{formatArs(tipFromPercent(subtotalCents, percent))}</span>
                  </button>
                );
              })}
            </div>
            {/* "Otro monto" is the input itself: typing in it replaces the picked percentage. */}
            <div class="tip-other-field">
              <div class={`tip-other-input${tipChoice === "other" ? " tip-option-selected" : ""}`}>
                <span aria-hidden="true">$</span>
                <input
                  id={TIP_OTHER_ID}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="Otro monto"
                  aria-label="Otro monto de propina, en pesos"
                  value={tipOther}
                  aria-invalid={tipError ? "true" : undefined}
                  aria-describedby={tipError ? `${TIP_OTHER_HELP_ID} ${TIP_OTHER_ID}-error` : TIP_OTHER_HELP_ID}
                  onFocus={() => {
                    if (tipChoice !== "other") setTipChoice("other");
                  }}
                  onInput={(event) => {
                    setTipChoice("other");
                    setTipOther(event.currentTarget.value);
                  }}
                />
              </div>
              {tipChoice === "other" && (
                <p class="field-help" id={TIP_OTHER_HELP_ID}>
                  Pesos enteros, hasta $50.000.
                </p>
              )}
              <FieldError id={`${TIP_OTHER_ID}-error`} message={tipError} />
            </div>
            <p class="field-help">Va completa para quien te lleva el pedido.</p>
          </fieldset>
        )}

        <div aria-live="polite" aria-atomic="true">
          {shortfall !== null && effectiveMinCents !== null && !outOfCoverage && (
            <p class="order-min-warning">
              El pedido mínimo es {formatArs(effectiveMinCents)}. Te faltan {formatArs(shortfall)}.
            </p>
          )}
        </div>

        {submitError && (
          <p class="field-error" role="alert">
            {submitError}
          </p>
        )}

        {limitReached ? (
          <OrderByWhatsapp
            storeName={storeName}
            whatsapp={whatsapp}
            lines={state.lines}
            products={priced}
            addonGroups={addonGroups}
          />
        ) : (
          <button
            type="submit"
            class="primary-button"
            disabled={submitting || !acceptingOrders || closed || quoting || coupon.pending || (isBelowMinOrder && !outOfCoverage)}
            aria-disabled={outOfCoverage ? "true" : undefined}
            aria-describedby={outOfCoverage ? COVERAGE_HINT_ID : undefined}
          >
            {submitting
              ? "Enviando…"
              : !acceptingOrders
                ? "Recepción pausada"
                : closed
                  ? "Local cerrado"
                  : quoting
                  ? "Calculando envío…"
                  : coupon.pending
                  ? "Revisando cupón…"
                  : "Enviar pedido"}
          </button>
        )}
        {outOfCoverage && (
          <p class="visually-hidden" id={COVERAGE_HINT_ID}>
            Tu dirección está fuera de la zona de entrega
          </p>
        )}
        <p class="order-note">Te vamos a avisar por WhatsApp cómo va tu pedido.</p>
        <p class="order-note">Al enviar, se abrirá WhatsApp con el detalle de tu pedido para coordinar con el local.</p>
      </form>

      {addressOpen && storeLocation && (
        <AddressDialog
          apiUrl={apiUrl}
          slug={slug}
          origin={storeLocation}
          initial={deliveryAddress}
          subtotalCents={subtotalCents}
          onClose={() => setAddressOpen(false)}
          onConfirm={(address) => {
            setDeliveryAddress(address);
            // Same pin, new quote: the store may have changed its zones since the last one.
            retryQuote();
            touch("address");
            orderSubmit.clearError();
          }}
        />
      )}

      {coverageOpen && (
        <CoverageDialog
          canTakeaway={offered.includes("takeaway")}
          onClose={() => setCoverageOpen(false)}
          onTakeaway={() => {
            change({ fulfillment: "takeaway" });
            touch("fulfillment");
            orderSubmit.clearError();
          }}
          onChangeAddress={() => setAddressOpen(true)}
        />
      )}
    </div>
  );
}

const COVERAGE_HINT_ID = "order-coverage-hint";

/** The shipping row while the zone price is unknown. */
function pendingShippingText(hasAddress: boolean, quote: QuoteState): string {
  if (!hasAddress) return "Según tu dirección";
  if (quote.status === "ready") return "Sin cobertura";
  if (quote.status === "error") return "No disponible";
  return "Calculando…";
}

interface DeliveryAddressFieldProps {
  address: OrderDelivery | null;
  quote: QuoteState;
  error: string | undefined;
  onEdit: () => void;
  onRetryQuote: () => void;
}

/** The address card of stores in `zones` mode: empty with "Agregar", or the address and its coverage. */
function DeliveryAddressField({ address, quote, error, onEdit, onRetryQuote }: DeliveryAddressFieldProps) {
  const errorId = `${FIELD_IDS.address}-error`;
  const lines = address ? addressLines(address) : null;
  // The diner's tag ("Casa", "Trabajo", "Otra") reads before the locality.
  const secondary = [address?.label ? ADDRESS_LABEL_TEXT[address.label] : "", lines?.secondary ?? ""]
    .filter(Boolean)
    .join(" · ");
  return (
    <div class="field">
      <div class={`address-card${error ? " address-card-invalid" : ""}`}>
        {lines ? (
          <span class="address-card-text">
            <strong class="address-card-main">{lines.main}</strong>
            {secondary && <span class="address-card-secondary">{secondary}</span>}
            {address?.unit && <span class="address-card-secondary">{address.unit}</span>}
            {address && isManualDelivery(address) ? (
              <span class="coverage-badge">Envío a confirmar por WhatsApp</span>
            ) : (
              <CoverageBadge quote={quote} onRetry={onRetryQuote} />
            )}
          </span>
        ) : (
          <span class="address-card-text">
            <strong class="address-card-main">Dirección de entrega</strong>
            <span class="address-card-secondary">Agregá dónde recibir tu pedido</span>
          </span>
        )}
        <button
          type="button"
          class="text-button"
          id={FIELD_IDS.address}
          aria-label={address ? "Cambiar la dirección de entrega" : "Agregar la dirección de entrega"}
          aria-describedby={error ? errorId : undefined}
          onClick={onEdit}
        >
          {address ? "Cambiar" : "Agregar"}
        </button>
      </div>
      <FieldError id={errorId} message={error} />
    </div>
  );
}

function CoverageBadge({ quote, onRetry }: { quote: QuoteState; onRetry: () => void }) {
  if (quote.status === "ready") {
    return quote.quote.covered ? (
      <span class="coverage-badge coverage-badge-ok">
        <span aria-hidden="true">●</span> Llega a tu dirección
      </span>
    ) : (
      <span class="coverage-badge coverage-badge-out">
        <span aria-hidden="true">●</span> Sin cobertura
      </span>
    );
  }
  if (quote.status === "error") {
    return (
      <span class="coverage-badge coverage-badge-out" role="alert">
        No pudimos calcular el envío.{" "}
        <button type="button" class="link-button" onClick={onRetry}>
          Reintentar
        </button>
      </span>
    );
  }
  return (
    <span class="coverage-badge" role="status">
      <span class="spinner" aria-hidden="true" /> Calculando envío…
    </span>
  );
}


function PriceChangesDialog({
  changes,
  onClose,
}: {
  changes: readonly PriceChangeDetail[];
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog ref={dialogRef} class="sheet" aria-labelledby="price-changes-title" onClose={onClose}>
      <div class="sheet-panel">
        <header class="sheet-header">
          <h2 class="sheet-title" id="price-changes-title">
            Algunos productos cambiaron
          </h2>
          <button type="button" class="icon-button" aria-label="Cerrar" onClick={onClose}>
            <span aria-hidden="true">✕</span>
          </button>
        </header>
        <ul style={{ margin: "12px 0 16px", paddingLeft: "18px", display: "grid", gap: "8px" }}>
          {changes.map((change, index) => (
            <li key={`${change.productId}-${change.variantId ?? ""}-${change.addonId ?? ""}-${index}`}>
              {describePriceChange(change)}
            </li>
          ))}
        </ul>
        <button type="button" class="primary-button" onClick={onClose}>
          Revisar y confirmar
        </button>
      </div>
    </dialog>
  );
}

function CouponField({ coupon }: { coupon: CouponControl }) {
  const { applied, checking, error, input } = coupon;
  const apply = () => {
    if (!checking && input.trim()) void coupon.apply(input);
  };
  return (
    <div class="field order-coupon">
      {applied ? (
        <>
          <span class="order-coupon-label">Cupón</span>
          <div class="order-coupon-applied">
            <div>
              <strong class="order-coupon-code">{applied.code}</strong>
              <span class="order-coupon-detail">
                {applied.summary}
                {applied.scope === "items" ? " en algunos productos" : " en tu compra"}
                {applied.needsPhone ? ". Lo confirmamos con tu teléfono" : ""}
              </span>
            </div>
            <button type="button" class="text-button" onClick={coupon.remove}>
              Quitar
            </button>
          </div>
        </>
      ) : (
        <>
          <label for="order-coupon-input">¿Tenés un cupón?</label>
          <div class="order-coupon-form">
            <input
              id="order-coupon-input"
              type="text"
              value={input}
              placeholder="Escribí tu código"
              maxLength={20}
              autoComplete="off"
              autoCapitalize="characters"
              aria-invalid={error ? "true" : undefined}
              aria-describedby={error ? "order-coupon-error" : undefined}
              onInput={(e) => coupon.setInput(e.currentTarget.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                apply();
              }}
            />
            <button type="button" class="text-button" disabled={checking || !input.trim()} onClick={apply}>
              {checking ? "Revisando…" : "Aplicar"}
            </button>
          </div>
        </>
      )}
      {error && (
        <p class="field-error" id="order-coupon-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

const COUPON_REJECTED_TITLES: Partial<Record<CouponRejectReason, string>> = {
  exhausted: "El cupón se agotó",
  expired: "El cupón ya venció",
  customer_limit: "Ya usaste este cupón",
};

function CouponRejectedDialog({
  info,
  oldTotalCents,
  newTotalCents,
  onSendWithout,
  onBack,
}: {
  info: CouponRejectedInfo;
  oldTotalCents: number;
  newTotalCents: number;
  onSendWithout: () => void;
  onBack: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const title = COUPON_REJECTED_TITLES[info.reason] ?? "El cupón no aplica";
  return (
    <dialog ref={dialogRef} class="sheet" aria-labelledby="coupon-rejected-title" onClose={onBack}>
      <div class="sheet-panel">
        <header class="sheet-header">
          <h2 class="sheet-title" id="coupon-rejected-title">
            {title}
          </h2>
          <button type="button" class="icon-button" aria-label="Cerrar" onClick={onBack}>
            <span aria-hidden="true">✕</span>
          </button>
        </header>
        <p style={{ margin: "12px 0" }}>{info.message}</p>
        <dl class="order-breakdown" style={{ marginBottom: "16px" }}>
          <div class="order-breakdown-row">
            <dt>Con cupón</dt>
            <dd>{formatArs(oldTotalCents)}</dd>
          </div>
          <div class="order-breakdown-total">
            <dt>Sin cupón</dt>
            <dd>
              <strong>{formatArs(newTotalCents)}</strong>
            </dd>
          </div>
        </dl>
        <div style={{ display: "grid", gap: "8px" }}>
          <button type="button" class="primary-button" onClick={onSendWithout}>
            Enviar por {formatArs(newTotalCents)}
          </button>
          <button type="button" class="text-button" onClick={onBack}>
            Volver al pedido
          </button>
        </div>
      </div>
    </dialog>
  );
}

function Notice({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div class="inline-notice" role="status">
      <p>{CART_MESSAGES.menuChanged}</p>
      <button type="button" class="text-button" onClick={onDismiss}>
        Entendido
      </button>
    </div>
  );
}

/** Always in the DOM so the polite live region announces the text when it appears. */
function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return (
    <p class="field-error" id={id} aria-live="polite">
      {message}
    </p>
  );
}

/** "Pedí por WhatsApp": the store hit its monthly online-orders cap, so the cart goes as a message (spec 25). */
function OrderByWhatsapp({
  storeName,
  whatsapp,
  lines,
  products,
  addonGroups,
}: {
  storeName: string;
  whatsapp: string | null;
  lines: readonly CartLine[];
  products: ReadonlyMap<string, CatalogProduct>;
  addonGroups: readonly PublicAddonGroup[];
}) {
  return (
    <>
      <p class="field-error" role="alert">
        {ORDER_LIMIT_MESSAGES.limitReached}
      </p>
      {whatsapp && (
        <a class="primary-button" href={whatsappManualUrl(whatsapp, cartWhatsappText(storeName, lines, products, addonGroups))}>
          {ORDER_LIMIT_MESSAGES.orderByWhatsapp}
        </a>
      )}
    </>
  );
}
