import { WHATSAPP_QR_MESSAGES, couponRejectMessage, type CouponRejectReason, type PriceChangeDetail } from "@menucito/shared";

/** Base class for business rule violations; routes translate them to HTTP responses by `code`. */
export abstract class DomainError extends Error {
  abstract readonly code: string;
  /** Extra fields for the error body (e.g. how many members block a role deletion). */
  readonly details?: Readonly<Record<string, unknown>>;
}

export class RestaurantNotFoundError extends DomainError {
  readonly code = "RESTAURANT_NOT_FOUND";
  constructor() {
    super("You do not have a restaurant yet");
  }
}

/** The restaurant's plan does not include the feature that was used. */
export class PlanFeatureError extends DomainError {
  readonly code = "PLAN_FEATURE";
}

/** The account's plan cap was reached (products, locales, etc.). */
export class PlanLimitError extends DomainError {
  readonly code = "PLAN_LIMIT";
  override readonly details: Readonly<Record<string, unknown>> | undefined;
  constructor(message: string, limit?: string) {
    super(message);
    this.details = limit ? { limit } : undefined;
  }
}

/** Invalid input detected by a service (beyond the route's schema validation). */
export class ValidationError extends DomainError {
  readonly code = "VALIDATION_ERROR";
}

/** The date range of a report is invalid (more than a year, or from after to). */
export class ReportRangeError extends DomainError {
  readonly code = "INVALID_REPORT_RANGE";
}

/** The locale used up the online orders of its plan this month (spec 25). */
export class OrderLimitReachedError extends DomainError {
  readonly code = "ORDER_LIMIT_REACHED";
  constructor(message = "Este local no está tomando pedidos online este mes.") {
    super(message);
  }
}

export class StorePausedError extends DomainError {
  readonly code = "STORE_PAUSED";
  constructor(message = "Este local no está recibiendo pedidos por ahora") {
    super(message);
  }
}

/** Destination locale is paused due to a plan downgrade (spec 20b/20c). */
export class LocalPausedError extends DomainError {
  readonly code = "LOCAL_PAUSED";
  constructor(message = "Este local está pausado. Pasá a Pro para reactivarlo.") {
    super(message);
  }
}

/** The store is outside its opening hours and does not take orders while closed. */
export class StoreClosedError extends DomainError {
  readonly code = "STORE_CLOSED";
  constructor(message = "El local está cerrado ahora") {
    super(message);
  }
}

export class BelowMinimumError extends DomainError {
  readonly code = "BELOW_MINIMUM";
  constructor(message = "El pedido no alcanza el monto mínimo") {
    super(message);
  }
}

export class PaymentMethodNotAcceptedError extends DomainError {
  readonly code = "PAYMENT_METHOD_NOT_ACCEPTED";
  constructor(message = "El método de pago no está habilitado") {
    super(message);
  }
}

export class FulfillmentNotOfferedError extends DomainError {
  readonly code = "FULFILLMENT_NOT_OFFERED";
  constructor(message = "La modalidad de entrega no está disponible") {
    super(message);
  }
}

export class ProductUnavailableError extends DomainError {
  readonly code = "PRODUCT_UNAVAILABLE";
  constructor(message = "El producto no está disponible") {
    super(message);
  }
}

export class VariantRequiredError extends DomainError {
  readonly code = "VARIANT_REQUIRED";
  constructor(message = "Elegí una variante para este producto") {
    super(message);
  }
}

export class AddonGroupNotFoundError extends DomainError {
  readonly code = "ADDON_GROUP_NOT_FOUND";
  constructor(message = "Grupo de adicionales no encontrado") {
    super(message);
  }
}

export class AddonGroupTitleTakenError extends DomainError {
  readonly code = "ADDON_GROUP_TITLE_TAKEN";
  constructor(message = "Ya tenés un grupo de adicionales con ese título") {
    super(message);
  }
}

export class AddonSelectionError extends DomainError {
  readonly code = "ADDON_SELECTION_INVALID";
  override readonly details: Readonly<Record<string, unknown>> | undefined;
  constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.details = details;
  }
}

export class PriceChangedError extends DomainError {
  readonly code = "PRICE_CHANGED";
  override readonly details: { changes: PriceChangeDetail[] } | undefined;
  constructor(message = "Los precios del pedido cambiaron", changes?: PriceChangeDetail[]) {
    super(message);
    this.details = changes ? { changes } : undefined;
  }
}

export class InvalidTransitionError extends DomainError {
  readonly code = "INVALID_TRANSITION";
  constructor(message = "Transición de estado no permitida") {
    super(message);
  }
}

/** An order cannot pass to `sent` without a courier; the board must assign one first. */
export class CourierRequiredError extends DomainError {
  readonly code = "COURIER_REQUIRED";
  constructor(message = "Asigná un repartidor antes de pasar el pedido a Enviado") {
    super(message);
  }
}

/** The order changed between the read and the write (a simultaneous assignment or status change). */
export class ConcurrentModificationError extends DomainError {
  readonly code = "CONCURRENT_MODIFICATION";
  constructor(message = "Otro cambio simultáneo ganó. Recargá el pedido y probá de nuevo.") {
    super(message);
  }
}

/** Only new, preparing or ready orders that were not settled can change their products (change 22). */
export class OrderNotEditableError extends DomainError {
  readonly code = "ORDER_NOT_EDITABLE";
  constructor(message = "Solo se pueden editar pedidos nuevos, en preparación o listos") {
    super(message);
  }
}

/** The member has orders assigned and cannot be deleted without losing their history. */
export class MemberHasHistoryError extends DomainError {
  readonly code = "MEMBER_HAS_HISTORY";
  constructor(message = "Este usuario tiene pedidos asignados. Desactivalo en lugar de eliminarlo.") {
    super(message);
  }
}

export class CashSessionAlreadyOpenError extends DomainError {
  readonly code = "CASH_SESSION_ALREADY_OPEN";
  constructor(message = "Ya hay una caja abierta: cerrala antes de abrir otra") {
    super(message);
  }
}

/** The action needs an open cash session (settlements, movements, close). */
export class NoOpenCashSessionError extends DomainError {
  readonly code = "NO_OPEN_CASH_SESSION";
  constructor(message = "Abrí la caja primero") {
    super(message);
  }
}

export class CashSessionClosedError extends DomainError {
  readonly code = "CASH_SESSION_CLOSED";
  constructor(message = "La caja de este turno ya está cerrada") {
    super(message);
  }
}

export class CashSessionNotFoundError extends DomainError {
  readonly code = "CASH_SESSION_NOT_FOUND";
  constructor(message = "Arqueo no encontrado") {
    super(message);
  }
}

export class CashMovementNotFoundError extends DomainError {
  readonly code = "CASH_MOVEMENT_NOT_FOUND";
  constructor(message = "Movimiento no encontrado") {
    super(message);
  }
}

/** The order already entered a cash session: undo the settlement before returning it to pending. */
export class OrderSettledError extends DomainError {
  readonly code = "ORDER_SETTLED";
  constructor(message = "El pedido ya está ingresado a la caja: deshacé el ingreso primero") {
    super(message);
  }
}

/** An automatic or already voided movement cannot be edited or voided. */
export class MovementLockedError extends DomainError {
  readonly code = "MOVEMENT_LOCKED";
  constructor(message = "Ese movimiento no se puede editar ni anular") {
    super(message);
  }
}

export class OrderNotFoundError extends DomainError {
  readonly code = "ORDER_NOT_FOUND";
  constructor(message = "Pedido no encontrado") {
    super(message);
  }
}

export class CustomerNotFoundError extends DomainError {
  readonly code = "CUSTOMER_NOT_FOUND";
  constructor(message = "Cliente no encontrado") {
    super(message);
  }
}

export class CustomerTagNotFoundError extends DomainError {
  readonly code = "CUSTOMER_TAG_NOT_FOUND";
  constructor(message = "Etiqueta no encontrada") {
    super(message);
  }
}

/** The phone already belongs to another customer of the local; `name` is that customer. */
export class PhoneInUseError extends DomainError {
  readonly code = "PHONE_IN_USE";
  readonly details: { name: string };
  constructor(name: string) {
    super(`Ese teléfono ya es de ${name}`);
    this.details = { name };
  }
}

export class CustomerTagNameTakenError extends DomainError {
  readonly code = "CUSTOMER_TAG_NAME_TAKEN";
  constructor(message = "Ya hay una etiqueta con ese nombre") {
    super(message);
  }
}

export class CustomerAddressNotFoundError extends DomainError {
  readonly code = "CUSTOMER_ADDRESS_NOT_FOUND";
  constructor(message = "Dirección no encontrada") {
    super(message);
  }
}

/** The order is already paid or entered in a cash drawer: its payment method cannot change. */
export class PaymentLockedError extends DomainError {
  readonly code = "PAYMENT_LOCKED";
  constructor(message = "El pedido ya está pagado o ingresado a la caja: no se puede cambiar el medio de pago") {
    super(message);
  }
}

export class TooManyOrdersError extends DomainError {
  readonly code = "TOO_MANY_ORDERS";
  constructor(message = "Demasiados pedidos en poco tiempo") {
    super(message);
  }
}

export class ExportTooLargeError extends DomainError {
  readonly code = "EXPORT_TOO_LARGE";
  constructor(message = "Hay demasiados pedidos para exportar. Acotá las fechas.") {
    super(message);
  }
}

/** The order number kept colliding with concurrent orders; the diner can safely send it again. */
export class OrderNumberConflictError extends DomainError {
  readonly code = "ORDER_NUMBER_CONFLICT";
  constructor(message = "No pudimos registrar tu pedido. Probá de nuevo en unos segundos.") {
    super(message);
  }
}

/** The address search is not available (no Google key, quota, outage); the owner can retry later. */
export class MapsUnavailableError extends DomainError {
  readonly code = "MAPS_UNAVAILABLE";
  constructor(message = "La búsqueda de direcciones no está disponible. Probá de nuevo en unos minutos.") {
    super(message);
  }
}

export class PlaceNotFoundError extends DomainError {
  readonly code = "PLACE_NOT_FOUND";
  constructor(message = "No encontramos esa dirección") {
    super(message);
  }
}

/** The delivery address is outside every active zone of the store. */
export class OutOfCoverageError extends DomainError {
  readonly code = "OUT_OF_COVERAGE";
  constructor(message = "Tu dirección está fuera de la zona de entrega") {
    super(message);
  }
}

/** The store does not deliver by zones, so the address search and the quote are not available. */
export class DeliveryZonesDisabledError extends DomainError {
  readonly code = "DELIVERY_ZONES_DISABLED";
  constructor(message = "Este local no usa zonas de entrega") {
    super(message);
  }
}

/** The store now delivers by zones and the order came with a typed address only (an outdated page). */
export class DeliveryLocationRequiredError extends DomainError {
  readonly code = "DELIVERY_LOCATION_REQUIRED";
  constructor(message = "Elegí tu dirección en el mapa para que el local calcule el envío") {
    super(message);
  }
}

/** Too many requests from the same address (IP) in a short time. */
export class RateLimitedError extends DomainError {
  readonly code = "RATE_LIMITED";
  constructor(message = "Hiciste muchas búsquedas seguidas. Probá de nuevo en unos minutos.") {
    super(message);
  }
}

/** The restaurant reached its daily cap of public Google Places / Geocoding calls. */
export class PlacesDailyLimitError extends DomainError {
  readonly code = "PLACES_DAILY_LIMIT";
  constructor(message = "Se alcanzó el límite diario de búsqueda de direcciones. Escribí tu dirección a mano.") {
    super(message);
  }
}

/** Manual address fallback is only accepted once the restaurant reached its daily Places limit. */
export class ManualAddressNotAllowedError extends DomainError {
  readonly code = "MANUAL_ADDRESS_NOT_ALLOWED";
  constructor(message = "Elegí tu dirección en el buscador para calcular el envío.") {
    super(message);
  }
}

export class MemberNotFoundError extends DomainError {
  readonly code = "MEMBER_NOT_FOUND";
  constructor(message = "Usuario no encontrado") {
    super(message);
  }
}

export class RoleNotFoundError extends DomainError {
  readonly code = "ROLE_NOT_FOUND";
  constructor(message = "Rol no encontrado") {
    super(message);
  }
}

/** The email already has an account (of another local, an owner, or someone who signed up alone). */
export class EmailInUseError extends DomainError {
  readonly code = "EMAIL_IN_USE";
  constructor(message = "Ya hay una cuenta con ese email.") {
    super(message);
  }
}

/** The owner's member cannot change role, be deactivated, get a new password or be deleted. */
export class OwnerImmutableError extends DomainError {
  readonly code = "OWNER_IMMUTABLE";
  constructor(message = "No se puede hacer esto con el dueño del local") {
    super(message);
  }
}

/** The system role ("Dueño") cannot be edited, deactivated or deleted. */
export class SystemRoleError extends DomainError {
  readonly code = "SYSTEM_ROLE";
  constructor(message = "El rol Dueño es del sistema y no se puede modificar") {
    super(message);
  }
}

export class RoleInUseError extends DomainError {
  readonly code = "ROLE_IN_USE";
  readonly details: { memberCount: number };
  constructor(memberCount: number) {
    super(`El rol tiene ${memberCount} ${memberCount === 1 ? "usuario" : "usuarios"}. Asignales otro rol antes de eliminarlo.`);
    this.details = { memberCount };
  }
}

export class RoleNameTakenError extends DomainError {
  readonly code = "ROLE_NAME_TAKEN";
  constructor(message = "Ya hay un rol con ese nombre") {
    super(message);
  }
}

/** WhatsApp is not configured in this environment (no Meta app id/secret). */
export class WhatsappUnavailableError extends DomainError {
  readonly code = "WHATSAPP_UNAVAILABLE";
  constructor(message = "WhatsApp no está disponible en este entorno") {
    super(message);
  }
}

/** Meta answered with an error while connecting the local. */
export class WhatsappError extends DomainError {
  readonly code = "WHATSAPP_ERROR";
  constructor(message = "No pudimos conectar WhatsApp. Probá de nuevo.") {
    super(message);
  }
}

/** The phone number is already connected by another local. */
export class WhatsappPhoneInUseError extends DomainError {
  readonly code = "WHATSAPP_PHONE_IN_USE";
  constructor(message = "Ese número de WhatsApp ya está conectado en otro local") {
    super(message);
  }
}

/** No server for WhatsApp by QR in this environment. */
export class WhatsappQrUnavailableError extends DomainError {
  readonly code = "WHATSAPP_QR_UNAVAILABLE";
  constructor() {
    super(WHATSAPP_QR_MESSAGES.unavailable);
  }
}

export class WhatsappQrFullError extends DomainError {
  readonly code = "WHATSAPP_QR_FULL";
  constructor() {
    super(WHATSAPP_QR_MESSAGES.full);
  }
}

/** The server that keeps the QR sessions did not answer. */
export class WhatsappQrServerError extends DomainError {
  readonly code = "WHATSAPP_QR_SERVER_ERROR";
  constructor() {
    super(WHATSAPP_QR_MESSAGES.serverDown);
  }
}

export class NotificationNotFoundError extends DomainError {
  readonly code = "NOTIFICATION_NOT_FOUND";
  constructor(message = "Aviso no encontrado") {
    super(message);
  }
}

export class AccountNotFoundError extends DomainError {
  readonly code = "ACCOUNT_NOT_FOUND";
  constructor(message = "Cuenta no encontrada") {
    super(message);
  }
}

export class SupportSessionNotFoundError extends DomainError {
  readonly code = "SUPPORT_SESSION_NOT_FOUND";
  constructor(message = "Sesión de soporte no encontrada") {
    super(message);
  }
}

export class SupportForbiddenError extends DomainError {
  readonly code = "SUPPORT_FORBIDDEN";
  constructor(message = "Esto se maneja desde el panel de Sale Comanda") {
    super(message);
  }
}

export class MpSubscriptionActiveError extends DomainError {
  readonly code = "MP_SUBSCRIPTION_ACTIVE";
  constructor(message = "Tiene una suscripción activa de Mercado Pago. Cancelala primero para no cobrarle dos veces.") {
    super(message);
  }
}

export class ManualPlanActiveError extends DomainError {
  readonly code = "MANUAL_PLAN_ACTIVE";
  constructor(message: string) {
    super(message);
  }
}

export class CouponNotFoundError extends DomainError {
  readonly code = "COUPON_NOT_FOUND";
  constructor(message = "Cupón no encontrado") {
    super(message);
  }
}

export class CouponCodeInUseError extends DomainError {
  readonly code = "COUPON_CODE_IN_USE";
  constructor(message = "Ya tenés un cupón con ese código") {
    super(message);
  }
}

export class CouponLockedError extends DomainError {
  readonly code = "COUPON_LOCKED";
  constructor(message = "Este cupón ya se usó en un pedido y no se puede cambiar ese campo") {
    super(message);
  }
}

export class CouponInUseError extends DomainError {
  readonly code = "COUPON_IN_USE";
  constructor(message = "Este cupón ya tuvo pedidos. Desactivalo en lugar de borrarlo.") {
    super(message);
  }
}

export class CouponRejectedError extends DomainError {
  readonly code = "COUPON_REJECTED";
  override readonly details: Readonly<Record<string, unknown>>;
  constructor(
    reason: CouponRejectReason,
    extra?: { minOrderCents?: number | null; newTotalCents?: number; code?: string },
  ) {
    super(couponRejectMessage(reason, extra?.minOrderCents));
    this.details = {
      reason,
      ...(extra?.minOrderCents != null ? { minOrderCents: extra.minOrderCents } : {}),
      ...(extra?.newTotalCents !== undefined ? { newTotalCents: extra.newTotalCents } : {}),
      ...(extra?.code ? { couponCode: extra.code } : {}),
    };
  }
}

export class CouponNoLongerAppliesError extends DomainError {
  readonly code = "COUPON_NO_LONGER_APPLIES";
  override readonly details: { couponCode: string; reason: CouponRejectReason };
  constructor(couponCode: string, reason: CouponRejectReason, minOrderCents?: number | null) {
    super(couponRejectMessage(reason, minOrderCents));
    this.details = { couponCode, reason };
  }
}

export class CouponNotOfferableError extends DomainError {
  readonly code = "COUPON_NOT_OFFERABLE";
  constructor(message = "Este cupón no se puede ofrecer en este local") {
    super(message);
  }
}

export class CustomerOptedOutError extends DomainError {
  readonly code = "CUSTOMER_OPTED_OUT";
  constructor(message = "Este cliente pidió que no le escriban por WhatsApp") {
    super(message);
  }
}

export class ForbiddenError extends DomainError {
  readonly code = "FORBIDDEN";
  constructor(message = "No tenés permiso para hacer esto") {
    super(message);
  }
}
