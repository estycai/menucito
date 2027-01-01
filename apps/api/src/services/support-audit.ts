import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Context } from "hono";
import { matchedRoutes } from "hono/route";
import { products, productVariants } from "../db/schema";
import type { AppEnv, MemberContext } from "../env";
import { auditServiceFor } from "./audit";

export interface SupportAuditSpec {
  action: string;
  label: string;
}

/**
 * Every write (non-GET) route of the owner API mapped to a stable audit action and Spanish label
 * (spec 27). A coverage test fails if any non-GET route in `OWNER_ROUTES` is missing from here.
 */
export const SUPPORT_AUDIT_ROUTES: Readonly<Record<string, SupportAuditSpec>> = {
  // Plan & billing (blocked for support with 403 SUPPORT_FORBIDDEN, still audited if attempted)
  "PUT /api/restaurants/me/plan": { action: "plan.change", label: "Intentó cambiar el plan" },
  "POST /api/billing/checkout": { action: "billing.checkout", label: "Intentó iniciar suscripción" },
  "POST /api/billing/cancel": { action: "billing.cancel", label: "Intentó cancelar suscripción" },
  "POST /api/billing/change": { action: "billing.change", label: "Intentó cambiar de plan" },
  "POST /api/billing/change/confirm": { action: "billing.change.confirm", label: "Intentó confirmar cambio de plan" },
  "POST /api/billing/change/cancel": { action: "billing.change.cancel", label: "Intentó cancelar cambio de plan" },
  "POST /api/billing/change/keep": { action: "billing.change.keep", label: "Intentó mantener el plan" },

  // Store / Mi local
  "PATCH /api/restaurants/me/appearance": { action: "store.appearance.update", label: "Editó apariencia del local" },
  "PATCH /api/restaurants/me/settings": { action: "store.settings.update", label: "Editó configuración del local" },
  "PUT /api/restaurants/me/location": { action: "store.location.update", label: "Editó ubicación y envío del local" },
  "PUT /api/restaurants/me/delivery-zones": { action: "store.delivery_zones.update", label: "Editó zonas de envío" },
  "PUT /api/restaurants/me/hours": { action: "store.hours.update", label: "Editó horarios del local" },
  "PUT /api/restaurants/me/logo": { action: "store.logo.upload", label: "Subió logo del local" },
  "DELETE /api/restaurants/me/logo": { action: "store.logo.delete", label: "Eliminó logo del local" },
  "PUT /api/restaurants/me/cover": { action: "store.cover.upload", label: "Subió portada del local" },
  "DELETE /api/restaurants/me/cover": { action: "store.cover.delete", label: "Eliminó portada del local" },

  // Categories
  "POST /api/categories": { action: "category.create", label: "Creó categoría" },
  "PUT /api/categories/order": { action: "category.reorder", label: "Reordenó categorías" },
  "PATCH /api/categories/:id": { action: "category.update", label: "Editó categoría" },
  "DELETE /api/categories/:id": { action: "category.delete", label: "Eliminó categoría" },
  "PUT /api/categories/:id/featured": { action: "category.featured", label: "Cambió categoría destacada" },
  "PUT /api/categories/:id/products/order": { action: "product.reorder", label: "Reordenó productos" },

  // Products
  "POST /api/products": { action: "product.create", label: "Creó producto" },
  "PATCH /api/products/:id": { action: "product.update", label: "Editó producto" },
  "DELETE /api/products/:id": { action: "product.delete", label: "Eliminó producto" },
  "PUT /api/products/:id/photo": { action: "product.photo.upload", label: "Subió foto de producto" },
  "DELETE /api/products/:id/photo": { action: "product.photo.delete", label: "Eliminó foto de producto" },
  "POST /api/products/:id/copy-to": { action: "product.copy", label: "Copió producto a otro local" },

  // Addon groups & menu transfer
  "POST /api/addon-groups": { action: "addon_group.create", label: "Creó grupo de adicionales" },
  "PUT /api/addon-groups/order": { action: "addon_group.reorder", label: "Reordenó grupos de adicionales" },
  "PUT /api/addon-groups/:id": { action: "addon_group.update", label: "Editó grupo de adicionales" },
  "POST /api/addon-groups/:id/duplicate": { action: "addon_group.duplicate", label: "Duplicó grupo de adicionales" },
  "PATCH /api/addon-groups/:id/visible": { action: "addon_group.visibility", label: "Cambió visibilidad de adicionales" },
  "DELETE /api/addon-groups/:id": { action: "addon_group.delete", label: "Eliminó grupo de adicionales" },
  "POST /api/menu/import": { action: "menu.import", label: "Importó menú de otro local" },
  "POST /api/menu/export": { action: "menu.export", label: "Exportó menú a otro local" },

  // Orders & order messages
  "POST /api/orders": { action: "order.create", label: "Intentó crear pedido" },
  "POST /api/orders/delivery-quote": { action: "order.quote", label: "Cotizó envío de pedido" },
  "POST /api/orders/coupon": { action: "order.coupon.validate", label: "Validó cupón de pedido" },
  "POST /api/orders/:id/notifications/:notificationId/retry": { action: "order.notification.retry", label: "Reintentó aviso de pedido" },
  "POST /api/orders/:id/notifications/open": { action: "order.notification.open", label: "Abrió WhatsApp para avisar de un pedido" },
  "PATCH /api/orders/:id/status": { action: "order.status", label: "Cambió estado de pedido" },
  "PATCH /api/orders/:id/payment": { action: "order.payment", label: "Cambió pago de pedido" },
  "PATCH /api/orders/:id/payment-method": { action: "order.payment_method", label: "Cambió medio de pago de pedido" },
  "POST /api/orders/:id/assign": { action: "order.assign", label: "Asignó repartidor a pedido" },
  "POST /api/orders/:id/items/preview": { action: "order.items.preview", label: "Previsualizó edición de pedido" },
  "PUT /api/orders/:id/items": { action: "order.items.update", label: "Editó productos de pedido" },
  "PUT /api/order-messages": { action: "order_messages.update", label: "Editó mensajes de pedido" },

  // Bell
  "POST /api/notifications/read": { action: "notifications.read", label: "Abrió la campanita" },

  // Customers & tags
  "POST /api/customers/import": { action: "customer.import", label: "Importó clientes" },
  "PATCH /api/customers/:id": { action: "customer.update", label: "Editó cliente" },
  "DELETE /api/customers/:id": { action: "customer.delete", label: "Eliminó cliente" },
  "DELETE /api/customers/:id/addresses/:addressId": { action: "customer.address.delete", label: "Eliminó dirección de cliente" },
  "POST /api/customer-tags": { action: "customer_tag.create", label: "Creó etiqueta de cliente" },
  "PATCH /api/customer-tags/:id": { action: "customer_tag.update", label: "Editó etiqueta de cliente" },
  "DELETE /api/customer-tags/:id": { action: "customer_tag.delete", label: "Eliminó etiqueta de cliente" },

  // Coupons (specs 28a & 28b)
  "POST /api/coupons": { action: "coupon.create", label: "Creó cupón" },
  "PATCH /api/coupons/:id": { action: "coupon.update", label: "Editó cupón" },
  "DELETE /api/coupons/:id": { action: "coupon.delete", label: "Eliminó cupón" },
  "PUT /api/coupons/message": { action: "coupon.message.update", label: "Editó mensaje de WhatsApp de cupones" },
  "POST /api/coupons/special": { action: "coupon.special.create", label: "Creó cupones especiales" },
  "POST /api/coupons/:id/links": { action: "coupon.links.offer", label: "Ofreció cupón a clientes" },
  "POST /api/coupons/:id/links/opened": { action: "coupon.links.opened", label: "Abrió WhatsApp para enviar cupón" },

  // Cash & deliveries
  "POST /api/cash-sessions": { action: "cash.open", label: "Abrió caja" },
  "POST /api/cash-sessions/current/movements": { action: "cash.movement.create", label: "Creó movimiento de caja" },
  "PATCH /api/cash-sessions/current/movements/:id": { action: "cash.movement.update", label: "Editó movimiento de caja" },
  "POST /api/cash-sessions/current/movements/:id/void": { action: "cash.movement.void", label: "Anuló movimiento de caja" },
  "POST /api/cash-sessions/current/settlements": { action: "cash.settle", label: "Ingresó pedido a caja" },
  "DELETE /api/cash-sessions/current/settlements/:orderId": { action: "cash.unsettle", label: "Deshizo ingreso a caja" },
  "POST /api/cash-sessions/current/courier-change": { action: "cash.courier_change", label: "Registró cambio de repartidor" },
  "POST /api/cash-sessions/current/close": { action: "cash.close", label: "Cerró caja" },
  "POST /api/deliveries/:id/delivered": { action: "delivery.delivered", label: "Marcó entrega como entregada" },

  // Members & roles
  "POST /api/members": { action: "member.create", label: "Creó usuario" },
  "PATCH /api/members/:id": { action: "member.update", label: "Editó usuario" },
  "PATCH /api/members/:id/active": { action: "member.active", label: "Cambió estado de usuario" },
  "PUT /api/members/:id/password": { action: "member.password", label: "Cambió contraseña de usuario" },
  "DELETE /api/members/:id": { action: "member.delete", label: "Eliminó usuario" },
  "POST /api/roles": { action: "role.create", label: "Creó rol" },
  "PATCH /api/roles/:id": { action: "role.update", label: "Editó rol" },
  "DELETE /api/roles/:id": { action: "role.delete", label: "Eliminó rol" },

  // Integrations
  "POST /api/integrations/whatsapp/connect": { action: "integration.whatsapp.connect", label: "Conectó WhatsApp" },
  "POST /api/integrations/whatsapp/use-as-local": {
    action: "integration.whatsapp.use_as_local",
    label: "Usó WhatsApp Business como WhatsApp del local",
  },
  "PATCH /api/integrations/whatsapp": { action: "integration.whatsapp.update", label: "Editó configuración de WhatsApp" },
  "DELETE /api/integrations/whatsapp": { action: "integration.whatsapp.disconnect", label: "Desconectó WhatsApp" },
  "POST /api/integrations/whatsapp/qr": { action: "integration.whatsapp_qr.connect", label: "Inició la conexión de WhatsApp por QR" },
  "PATCH /api/integrations/whatsapp/qr": { action: "integration.whatsapp_qr.update", label: "Editó configuración de WhatsApp por QR" },
  "DELETE /api/integrations/whatsapp/qr": { action: "integration.whatsapp_qr.disconnect", label: "Desconectó WhatsApp por QR" },
};

function formatPrice(cents: number): string {
  const pesos = Math.round(cents / 100);
  return `$ ${new Intl.NumberFormat("es-AR").format(pesos)}`;
}

interface ProductSnapshot {
  name: string;
  priceCents: number;
  available: boolean;
  variants: { id: string; name: string; priceCents: number }[];
}

export interface AuditCapture {
  routeKey: string;
  body: Record<string, unknown> | null;
  beforeProduct: ProductSnapshot | null;
}

function resolveRoutePattern(c: Context<AppEnv>): string {
  const routes = matchedRoutes(c);
  for (let i = routes.length - 1; i >= 0; i--) {
    const r = routes[i];
    if (r && r.method !== "ALL") return r.path;
  }
  return c.req.path;
}

/** Captures pre-mutation state for routes whose audit entry includes product name / price / availability details. */
export async function captureBeforeSupportWrite(
  c: Context<AppEnv>,
  member: MemberContext,
): Promise<AuditCapture> {
  const method = c.req.method;
  const matchedPath = resolveRoutePattern(c);
  const routeKey = `${method} ${matchedPath}`;

  let body: Record<string, unknown> | null = null;
  const contentType = c.req.header("Content-Type") ?? "";
  if (contentType.toLowerCase().includes("application/json")) {
    const parsed = await c.req.raw.clone().json().catch(() => null);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  }

  let beforeProduct: ProductSnapshot | null = null;
  if (routeKey === "PATCH /api/products/:id" || routeKey === "DELETE /api/products/:id") {
    const productId = c.req.param("id") ?? /^\/api\/products\/([^/]+)$/.exec(c.req.path)?.[1];
    if (productId) {
      const db = drizzle(c.env.DB);
      const row = await db
        .select({ name: products.name, priceCents: products.priceCents, available: products.available })
        .from(products)
        .where(and(eq(products.id, productId), eq(products.restaurantId, member.restaurantId)))
        .get();
      if (row) {
        const variants = await db
          .select({ id: productVariants.id, name: productVariants.name, priceCents: productVariants.priceCents })
          .from(productVariants)
          .where(eq(productVariants.productId, productId))
          .all();
        beforeProduct = { ...row, variants };
      }
    }
  }

  return { routeKey, body, beforeProduct };
}

function buildProductDetails(capture: AuditCapture): { labelSuffix: string | null; detail: string | null } {
  const { routeKey, body, beforeProduct } = capture;
  const bodyName = typeof body?.name === "string" && body.name.trim() ? body.name.trim() : null;
  const labelSuffix = bodyName ?? beforeProduct?.name ?? null;

  if (routeKey === "POST /api/products") {
    const parts: string[] = [];
    if (typeof body?.priceCents === "number") parts.push(`precio ${formatPrice(body.priceCents)}`);
    if (body?.available === false) parts.push("agotado sí");
    return { labelSuffix, detail: parts.length > 0 ? parts.join(" · ") : null };
  }

  if (routeKey === "PATCH /api/products/:id" && beforeProduct && body) {
    const parts: string[] = [];
    if (typeof body.priceCents === "number" && body.priceCents !== beforeProduct.priceCents) {
      parts.push(`precio ${formatPrice(beforeProduct.priceCents)} → ${formatPrice(body.priceCents)}`);
    }
    if (typeof body.available === "boolean" && body.available !== beforeProduct.available) {
      parts.push(body.available ? "agotado no" : "agotado sí");
    }
    if (Array.isArray(body.variants)) {
      const prevById = new Map(beforeProduct.variants.map((v) => [v.id, v]));
      for (const raw of body.variants) {
        if (!raw || typeof raw !== "object") continue;
        const v = raw as { id?: string; name?: string; priceCents?: number };
        if (typeof v.priceCents !== "number") continue;
        const prev = v.id ? prevById.get(v.id) : undefined;
        if (prev && prev.priceCents !== v.priceCents) {
          parts.push(`variante ${v.name ?? prev.name} ${formatPrice(prev.priceCents)} → ${formatPrice(v.priceCents)}`);
        }
      }
    }
    return { labelSuffix, detail: parts.length > 0 ? parts.join(" · ") : null };
  }

  return { labelSuffix, detail: null };
}

/** Records a support-mode write in `superadmin_audit`. Never throws (audit failure must not break responses). */
export async function recordSupportWrite(
  c: Context<AppEnv>,
  member: MemberContext,
  capture: AuditCapture,
): Promise<void> {
  if (!member.supportSession) return;
  const spec = SUPPORT_AUDIT_ROUTES[capture.routeKey];
  const action = spec?.action ?? "unknown";
  let label = spec?.label ?? capture.routeKey;
  let detail: string | null = null;

  if (
    capture.routeKey === "POST /api/products" ||
    capture.routeKey === "PATCH /api/products/:id" ||
    capture.routeKey === "DELETE /api/products/:id"
  ) {
    const productInfo = buildProductDetails(capture);
    if (productInfo.labelSuffix) label = `${label} · ${productInfo.labelSuffix}`;
    detail = productInfo.detail;
  } else if (
    (capture.routeKey === "POST /api/categories" || capture.routeKey === "PATCH /api/categories/:id") &&
    typeof capture.body?.name === "string" &&
    capture.body.name.trim()
  ) {
    label = `${label} · ${capture.body.name.trim()}`;
  }

  const status = c.res.status;
  const result = status < 400 ? "ok" : "error";

  try {
    await auditServiceFor(c.env.DB).record({
      origin: "support",
      actorEmail: member.supportSession.actorEmail,
      accountId: member.accountId,
      restaurantId: member.restaurantId,
      supportSessionId: member.supportSession.id,
      action,
      label,
      detail,
      result,
      status,
    });
  } catch (error) {
    console.error("[support-audit] failed to record audit entry", error);
  }
}
