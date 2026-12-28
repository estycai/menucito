import type { Access, PermissionKey, PlanId } from "@menucito/shared";
import { accessApi } from "./access";
import { planHas, requiredPlanFor, type PlanFeature } from "./plans";

export interface NavItem {
  id: string;
  label: string;
  to: string;
  /** Page title of the section. */
  title: string;
  /** Plan feature the section needs (spec 25): without it the section shows a lock and the nav a plan pill. */
  planFeature?: PlanFeature;
  /** Shows the "NUEVO" pill next to the label. */
  isNew?: true;
  /** The `<section>.view` key a member needs to see the section. */
  permission?: PermissionKey;
  /** Only the owner sees it; it is not a permission anyone can be given. */
  ownerOnly?: true;
  /** Only a member marked as a courier sees it (change 13): the mark, not a permission, enables it. */
  courierOnly?: true;
  /** Shown with a "Solo ver" tag in the sidebar while in support mode (spec 27). */
  supportReadOnly?: true;
}

/** Panel sections in the order of the design canvas ("Usuarios" goes after "Mi local", spec 12). */
export const NAV_ITEMS: readonly NavItem[] = [
  { id: "summary", label: "Resumen", to: "/", title: "Resumen", permission: "summary.view" },
  { id: "orders", label: "Pedidos", to: "/pedidos", title: "Pedidos", permission: "orders.view", supportReadOnly: true },
  { id: "customers", label: "Clientes", to: "/clientes", title: "Clientes", permission: "customers.view", planFeature: "customers", supportReadOnly: true },
  { id: "coupons", label: "Cupones", to: "/cupones", title: "Cupones", permission: "coupons.view", planFeature: "coupons", supportReadOnly: true },
  { id: "cash", label: "Cajas", to: "/cajas", title: "Cajas", permission: "cash.view", planFeature: "cashRegister", supportReadOnly: true },
    {
    id: "couriers",
    label: "Repartidores",
    to: "/repartidores",
    title: "Repartidores",
    permission: "couriers.view",
    planFeature: "couriers",
  },
  { id: "deliveries", label: "Mis repartos", to: "/mis-repartos", title: "Mis repartos", courierOnly: true },
  { id: "menu", label: "Mi menú", to: "/menu", title: "Mi menú", permission: "menu.view" },
  { id: "local", label: "Mi local", to: "/local", title: "Mi local", permission: "store.view" },
  { id: "users", label: "Usuarios", to: "/usuarios", title: "Usuarios", ownerOnly: true },
  {
    id: "integrations",
    label: "Integraciones",
    to: "/integraciones",
    title: "Integraciones",
    permission: "integrations.view",
    planFeature: "customers",
  },
  { id: "stats", label: "Reportes", to: "/reportes", title: "Reportes", planFeature: "reports", permission: "stats.view", supportReadOnly: true },
  { id: "plan", label: "Plan y pagos", to: "/plan", title: "Plan y pagos", ownerOnly: true },
];

/** Whether `access` may open `item`: owner-only items need the owner (or support except Plan y pagos). */
export function canSeeNavItem(
  item: NavItem,
  access: Access | null | undefined,
  options: { isSupport?: boolean } = {},
): boolean {
  const isSupport = Boolean(options.isSupport);
  if (isSupport && item.id === "plan") return false;
  const { can, isOwner } = accessApi(access);
  if (item.ownerOnly) return isOwner || isSupport;
  // The courier section follows the `is_courier` mark, on top of whatever the role's permissions grant.
  if (item.courierOnly) return Boolean(access?.active && access.isCourier);
  return item.permission ? can(item.permission) : true;
}

/** The sections of the menu the member may open, in menu order. Empty while `access` is unknown. */
export function visibleNavItems(
  access: Access | null | undefined,
  options: { isSupport?: boolean } = {},
): NavItem[] {
  return access ? NAV_ITEMS.filter((item) => canSeeNavItem(item, access, options)) : [];
}

/**
 * The nav item that owns `pathname`, or `null`. `/` matches only exactly; every other item matches its
 * path or a sub-path on a segment boundary (`/menu/products/x` yes, `/menuX` no). A trailing slash is ignored.
 */
export function activeNavItem(pathname: string): NavItem | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") || "/" : pathname;
  return (
    NAV_ITEMS.find((item) => (item.to === "/" ? path === "/" : path === item.to || path.startsWith(`${item.to}/`))) ??
    null
  );
}

/** The plan that unlocks `item` when `plan` lacks its feature (the nav pill), or `null` when nothing is locked. */
export function navPlanLock(item: NavItem, plan: string): PlanId | null {
  if (!item.planFeature || planHas(plan, item.planFeature)) return null;
  return requiredPlanFor(item.planFeature);
}

export const documentTitle = (section: string) => `${section} · Sale Comanda`;
