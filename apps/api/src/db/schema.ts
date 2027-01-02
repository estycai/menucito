import { sql } from "drizzle-orm";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// Tables follow the Better Auth core schema (user, session, account, verification).

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).default(false).notNull(),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_user_id_idx").on(t.userId)],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("account_user_id_idx").on(t.userId)],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

/** Better Auth rate limit counters (`rateLimit.storage: "database"`): memory is per isolate on Workers. */
export const rateLimit = sqliteTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: integer("last_request").notNull(),
});

// Owner account: holds the plan and groups every locale, role and member of an owner.
export const ownerAccounts = sqliteTable("owner_accounts", {
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id")
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: "cascade" }),
  plan: text("plan").notNull().default("free"),
  maxLocalesOverride: integer("max_locales_override"),
  // Locales beyond the plan's included ones (Pro only, spec 25); billing writes it in 21c.
  extraLocales: integer("extra_locales").notNull().default(0),
  // End of an active manual paid plan (spec 27); null when no manual plan is active.
  manualPaidUntil: integer("manual_paid_until", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export type OwnerAccountRow = typeof ownerAccounts.$inferSelect;
export type NewOwnerAccountRow = typeof ownerAccounts.$inferInsert;

// Locales of an owner account. Plan and status live on `owner_accounts`.
// `owner_id` is kept non-unique so migration 0021 does not drop/rebuild `restaurants` across child FKs.
export const restaurants = sqliteTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => ownerAccounts.id, { onDelete: "cascade" }),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    whatsapp: text("whatsapp").notNull(),
    delivery: integer("delivery", { mode: "boolean" }).notNull(),
    takeaway: integer("takeaway", { mode: "boolean" }).notNull(),
    // Set when a plan downgrade pauses the locale: read-only in the admin, "not available" for diners.
    pausedAt: integer("paused_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("restaurants_account_id_idx").on(t.accountId)],
);

/** `restaurants.paused_at is not null` as a boolean, for the queries that list locales. */
export const localePaused = sql<boolean>`${restaurants.pausedAt} is not null`.mapWith(Boolean);

// How the restaurant looks (1:1 with `restaurants`, created in the same batch as the restaurant).
// `logo_url` and `cover_url` hold the public path of the image (the R2 key is derived from it).
// `bg_color` and `primary_color` are `#RRGGBB` (uppercase); `NULL` means "use the default color".
export const restaurantAppearance = sqliteTable("restaurant_appearance", {
  restaurantId: text("restaurant_id")
    .primaryKey()
    .references(() => restaurants.id, { onDelete: "cascade" }),
  logoUrl: text("logo_url"),
  coverUrl: text("cover_url"),
  description: text("description").notNull().default(""),
  bgColor: text("bg_color"),
  primaryColor: text("primary_color"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export type AppearanceRow = typeof restaurantAppearance.$inferSelect;

/** A restaurant as the services see it: its own row merged with its account's plan and appearance fields. */
export type RestaurantRow = typeof restaurants.$inferSelect &
  Pick<OwnerAccountRow, "plan"> &
  Pick<AppearanceRow, "logoUrl" | "coverUrl" | "description" | "bgColor" | "primaryColor">;
/** Input of `RestaurantsRepository.insert`: the appearance row is created with its defaults. */
export type NewRestaurantRow = typeof restaurants.$inferInsert;

// Store settings (1:1 with `restaurants`, created in the same batch as the restaurant).
export const restaurantSettings = sqliteTable("restaurant_settings", {
  restaurantId: text("restaurant_id")
    .primaryKey()
    .references(() => restaurants.id, { onDelete: "cascade" }),
  acceptingOrders: integer("accepting_orders", { mode: "boolean" }).notNull().default(true),
  minOrderCents: integer("min_order_cents"),
  shippingCents: integer("shipping_cents").notNull().default(0),
  // With hours set and the store closed, take orders anyway (prepared when it opens) instead of
  // leaving the menu browse-only.
  acceptOrdersOutsideHours: integer("accept_orders_outside_hours", { mode: "boolean" }).notNull().default(false),
  // `flat` charges `shipping_cents` everywhere; `zones` prices by the `delivery_zones` rows.
  deliveryMode: text("delivery_mode").notNull().default("flat"),
  // The store's own location, the origin of radius and ring zones (`NULL` until the owner sets it).
  address: text("address"),
  addressNotes: text("address_notes"),
  lat: real("lat"),
  lng: real("lng"),
  placeId: text("place_id"),
  // Base WhatsApp message for coupon offers (spec 28b); `NULL` uses `DEFAULT_COUPON_MESSAGE`.
  couponMessage: text("coupon_message"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export type StoreSettingsRow = typeof restaurantSettings.$inferSelect;
export type NewStoreSettingsRow = typeof restaurantSettings.$inferInsert;

// Store payment methods (N:1 with `restaurants`, composite PK `(restaurant_id, method)`).
export const restaurantPaymentMethods = sqliteTable(
  "restaurant_payment_methods",
  {
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    method: text("method").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    alias: text("alias"),
    holderName: text("holder_name"),
  },
  (t) => [primaryKey({ columns: [t.restaurantId, t.method] })],
);

export type PaymentMethodRow = typeof restaurantPaymentMethods.$inferSelect;
export type NewPaymentMethodRow = typeof restaurantPaymentMethods.$inferInsert;

// Menu categories. `position` is 0-based per restaurant; lists sort by position, then created_at.
// Names are unique per restaurant ignoring case. SQLite `lower()` only folds ASCII, so names that
// differ only in the case of an accented letter (e.g. "Ñoquis" / "ñoquis") are both accepted.
// `is_featured` marks the one category shown first in the public menu; a partial unique index
// keeps it to at most one per restaurant.
export const categories = sqliteTable(
  "categories",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    isFeatured: integer("is_featured", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("categories_restaurant_position_idx").on(t.restaurantId, t.position),
    uniqueIndex("categories_restaurant_name_unique").on(t.restaurantId, sql`lower(${t.name})`),
    uniqueIndex("categories_one_featured_per_restaurant")
      .on(t.restaurantId)
      .where(sql`${t.isFeatured} = 1`),
  ],
);

// Products. `price_cents` is an integer amount of ARS cents (no float rounding). `image_url` holds
// the public path of the single photo (the R2 key is derived from it). `available = false` means
// "Agotado". `position` is 0-based per category. A category with products cannot be deleted
// (`on delete restrict`, also checked by the service).
export const products = sqliteTable(
  "products",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    categoryId: text("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    priceCents: integer("price_cents").notNull(),
    imageUrl: text("image_url"),
    available: integer("available", { mode: "boolean" }).notNull().default(true),
    position: integer("position").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("products_restaurant_category_position_idx").on(t.restaurantId, t.categoryId, t.position)],
);

// Product variants (Pro). `position` is the 0-based order inside the product.
// `cost_cents` is optional (internal margin display only, never published). Deleting a product
// deletes its variants.
export const productVariants = sqliteTable(
  "product_variants",
  {
    id: text("id").primaryKey(),
    productId: text("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    priceCents: integer("price_cents").notNull(),
    costCents: integer("cost_cents"),
    visible: integer("visible", { mode: "boolean" }).notNull().default(true),
    available: integer("available", { mode: "boolean" }).notNull().default(true),
    position: integer("position").notNull(),
  },
  (t) => [index("product_variants_product_position_idx").on(t.productId, t.position)],
);

// Addon groups (Pro, spec 23b). Required groups are always shown before optional ones, each block
// ordered by `position`. Titles are unique per restaurant ignoring case.
export const addonGroups = sqliteTable(
  "addon_groups",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    required: integer("required", { mode: "boolean" }).notNull().default(false),
    minQty: integer("min_qty").notNull().default(0),
    maxQty: integer("max_qty").notNull().default(1),
    visible: integer("visible", { mode: "boolean" }).notNull().default(true),
    position: integer("position").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("addon_groups_restaurant_title_unique").on(t.restaurantId, sql`lower(${t.title})`),
    index("addon_groups_restaurant_required_position_idx").on(t.restaurantId, t.required, t.position),
  ],
);

// Individual addon items belonging to an addon group.
export const addons = sqliteTable(
  "addons",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => addonGroups.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    priceCents: integer("price_cents").notNull(),
    costCents: integer("cost_cents"),
    maxQty: integer("max_qty").notNull().default(1),
    visible: integer("visible", { mode: "boolean" }).notNull().default(true),
    available: integer("available", { mode: "boolean" }).notNull().default(true),
    position: integer("position").notNull(),
  },
  (t) => [index("addons_group_position_idx").on(t.groupId, t.position)],
);

// N:M assignment between products and addon groups.
export const productAddonGroups = sqliteTable(
  "product_addon_groups",
  {
    productId: text("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    groupId: text("group_id")
      .notNull()
      .references(() => addonGroups.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.productId, t.groupId] }),
    index("product_addon_groups_group_idx").on(t.groupId),
  ],
);

// Customers table (find or create on first order by restaurant_id + phone).
export const customers = sqliteTable(
  "customers",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    phone: text("phone").notNull(),
    address: text("address"),
    notes: text("notes"),
    firstOrderAt: integer("first_order_at", { mode: "timestamp_ms" }),
    // WhatsApp notices (change 17a): when and where the customer accepted, and whether they asked
    // not to be written to. `whatsapp_opt_in_at = NULL` means there is no permission.
    whatsappOptInAt: integer("whatsapp_opt_in_at", { mode: "timestamp_ms" }),
    // `web` | `manual`.
    whatsappOptInSource: text("whatsapp_opt_in_source"),
    whatsappOptOut: integer("whatsapp_opt_out", { mode: "boolean" }).notNull().default(false),
    // Last message the customer sent to the store (change 17b): Meta's 24-hour window.
    waLastInboundAt: integer("wa_last_inbound_at", { mode: "timestamp_ms" }),
    /** Meta's per-business user id, when the webhook sends it. */
    waBsuid: text("wa_bsuid"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("customers_restaurant_phone_unique").on(t.restaurantId, t.phone),
    index("customers_restaurant_bsuid_idx").on(t.restaurantId, t.waBsuid),
  ],
);

// Tags the owner creates to label customers (change 17a). Names are unique per restaurant ignoring
// case; the color is one of the fixed palette.
export const customerTags = sqliteTable(
  "customer_tags",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("customer_tags_restaurant_name_unique").on(t.restaurantId, sql`lower(${t.name})`)],
);

// N:M between customers and tags; both sides cascade.
export const customerTagLinks = sqliteTable(
  "customer_tag_links",
  {
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => customerTags.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.customerId, t.tagId] }),
    index("customer_tag_links_tag_idx").on(t.tagId),
  ],
);

// Addresses a customer used before (N:1 with `customers`), geocoded so they can be offered again.
export const customerAddresses = sqliteTable(
  "customer_addresses",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    // `home` | `work` | `other`; `NULL` when the customer did not label it.
    label: text("label"),
    formattedAddress: text("formatted_address").notNull(),
    locality: text("locality"),
    lat: real("lat").notNull(),
    lng: real("lng").notNull(),
    placeId: text("place_id"),
    betweenStreets: text("between_streets"),
    unit: text("unit"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("customer_addresses_customer_idx").on(t.customerId)],
);

// Delivery zones of a store (used when `restaurant_settings.delivery_mode` is `zones`). The first
// active zone by `sort` that contains the address wins. Shape and pricing columns are filled
// according to `shape` and `pricing`; the shared zod schema validates the combination.
export const deliveryZones = sqliteTable(
  "delivery_zones",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // `#RRGGBB` (uppercase), how the zone is drawn on the map.
    color: text("color").notNull(),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    sort: integer("sort").notNull(),
    // `radius` | `ring` | `polygon`.
    shape: text("shape").notNull(),
    radiusM: integer("radius_m"),
    innerRadiusM: integer("inner_radius_m"),
    // JSON `[[lat, lng], ...]` when `shape` is `polygon`.
    polygon: text("polygon"),
    // `fixed` | `per_km`.
    pricing: text("pricing").notNull(),
    priceCents: integer("price_cents"),
    baseCents: integer("base_cents"),
    perKmCents: integer("per_km_cents"),
    minShippingCents: integer("min_shipping_cents"),
    maxShippingCents: integer("max_shipping_cents"),
    minOrderCents: integer("min_order_cents"),
    freeFromCents: integer("free_from_cents"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("delivery_zones_restaurant_sort_idx").on(t.restaurantId, t.sort)],
);

// Opening hours of a store: one row per slot of a weekday (0 = Sunday), in minutes since midnight
// (Argentina time). `closes_at <= opens_at` crosses midnight (19:00–01:00). A weekday without rows is
// closed. `sort` is the slot's position within its day.
export const restaurantHours = sqliteTable(
  "restaurant_hours",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    weekday: integer("weekday").notNull(),
    opensAt: integer("opens_at").notNull(),
    closesAt: integer("closes_at").notNull(),
    // `all` | `delivery` | `takeaway`.
    fulfillment: text("fulfillment").notNull(),
    sort: integer("sort").notNull(),
  },
  (t) => [index("restaurant_hours_restaurant_weekday_sort_idx").on(t.restaurantId, t.weekday, t.sort)],
);

// Discount coupons (spec 28a). Scoped to the owner account; usage is counted from non-cancelled `orders`.
export const promoCodes = sqliteTable(
  "promo_codes",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => ownerAccounts.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    // `percent` | `fixed`.
    kind: text("kind").notNull(),
    // Integer 1..100 for `percent`, or ARS cents for `fixed`.
    value: integer("value").notNull(),
    // Optional cap in ARS cents (only for `percent`).
    capCents: integer("cap_cents"),
    // `all` | `items`.
    scope: text("scope").notNull().default("all"),
    // `everyone` | `linked`.
    audience: text("audience").notNull().default("everyone"),
    allLocales: integer("all_locales", { mode: "boolean" }).notNull().default(true),
    minOrderCents: integer("min_order_cents"),
    maxUses: integer("max_uses"),
    maxUsesPerCustomer: integer("max_uses_per_customer").default(1),
    // Argentina calendar day keys `YYYY-MM-DD` (starts at 00:00 AR, ends includes full day).
    startsAt: text("starts_at"),
    endsAt: text("ends_at"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("promo_codes_account_code_unique").on(t.accountId, sql`lower(${t.code})`),
    index("promo_codes_account_idx").on(t.accountId),
  ],
);

// Locales covered by a coupon when `all_locales` is false (empty when `all_locales` is true).
export const promoCodeLocales = sqliteTable(
  "promo_code_locales",
  {
    promoCodeId: text("promo_code_id")
      .notNull()
      .references(() => promoCodes.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.promoCodeId, t.restaurantId] }),
    index("promo_code_locales_restaurant_idx").on(t.restaurantId),
  ],
);

// Explicit product or category targets per locale when `scope = 'items'`.
export const promoCodeTargets = sqliteTable(
  "promo_code_targets",
  {
    id: text("id").primaryKey(),
    promoCodeId: text("promo_code_id")
      .notNull()
      .references(() => promoCodes.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    productId: text("product_id").references(() => products.id, { onDelete: "cascade" }),
    categoryId: text("category_id").references(() => categories.id, { onDelete: "cascade" }),
  },
  (t) => [
    index("promo_code_targets_coupon_restaurant_idx").on(t.promoCodeId, t.restaurantId),
    index("promo_code_targets_product_idx").on(t.productId),
    index("promo_code_targets_category_idx").on(t.categoryId),
  ],
);

// Customers linked to a coupon (by normalized phone, account-wide). `extra_uses` is incremented in 28b.
export const promoCodeCustomers = sqliteTable(
  "promo_code_customers",
  {
    promoCodeId: text("promo_code_id")
      .notNull()
      .references(() => promoCodes.id, { onDelete: "cascade" }),
    phone: text("phone").notNull(),
    extraUses: integer("extra_uses").notNull().default(0),
    linkedAt: integer("linked_at", { mode: "timestamp_ms" }).notNull(),
    linkedByMemberId: text("linked_by_member_id").references(() => restaurantMembers.id, { onDelete: "set null" }),
    whatsappOpenedAt: integer("whatsapp_opened_at", { mode: "timestamp_ms" }),
    whatsappOpenedByMemberId: text("whatsapp_opened_by_member_id").references(() => restaurantMembers.id, { onDelete: "set null" }),
  },
  (t) => [
    primaryKey({ columns: [t.promoCodeId, t.phone] }),
    index("promo_code_customers_phone_idx").on(t.phone),
  ],
);

// Orders table. Correlative number per restaurant, idempotent client_token.
export const orders = sqliteTable(
  "orders",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    customerId: text("customer_id").references(() => customers.id, { onDelete: "set null" }),
    number: integer("number").notNull(),
    clientToken: text("client_token").notNull(),
    status: text("status").notNull().default("new"),
    paymentStatus: text("payment_status").notNull().default("pending"),
    fulfillment: text("fulfillment").notNull(),
    paymentMethod: text("payment_method").notNull(),
    // `web` for orders placed from the public menu; `local` or `whatsapp` for the ones loaded by hand.
    source: text("source").notNull().default("web"),
    // Cash part of a `split` order and "¿Con cuánto abonás?"; both `NULL` unless they apply.
    splitCashCents: integer("split_cash_cents"),
    cashTenderedCents: integer("cash_tendered_cents"),
    customerName: text("customer_name").notNull(),
    customerPhone: text("customer_phone").notNull(),
    deliveryAddress: text("delivery_address"),
    // Snapshot of the geocoded delivery address and the zone that priced it (all `NULL` for
    // takeaway, flat-rate stores and orders placed before delivery zones).
    deliveryLat: real("delivery_lat"),
    deliveryLng: real("delivery_lng"),
    deliveryPlaceId: text("delivery_place_id"),
    deliveryUnit: text("delivery_unit"),
    deliveryBetweenStreets: text("delivery_between_streets"),
    // Diner's tag for the address: `home`, `work` or `other`.
    deliveryLabel: text("delivery_label"),
    deliveryZoneId: text("delivery_zone_id").references(() => deliveryZones.id, { onDelete: "set null" }),
    deliveryZoneName: text("delivery_zone_name"),
    deliveryDistanceM: integer("delivery_distance_m"),
    // True when the diner fell back to a manual address after the restaurant hit the daily Places limit.
    deliveryFeePending: integer("delivery_fee_pending", { mode: "boolean" }).notNull().default(false),
    notes: text("notes"),
    subtotalCents: integer("subtotal_cents").notNull(),
    shippingCents: integer("shipping_cents").notNull(),
    discountCents: integer("discount_cents").notNull().default(0),
    // Courier tip, kept apart from the products subtotal and the shipping.
    tipCents: integer("tip_cents").notNull().default(0),
    totalCents: integer("total_cents").notNull(),
    promoCodeId: text("promo_code_id").references(() => promoCodes.id, { onDelete: "set null" }),
    // Snapshot of the applied coupon code (spec 28a), kept even if the code is later renamed or deleted.
    couponCode: text("coupon_code"),
    // Courier who took the order (set when it goes from ready to sent). `NO ACTION` for the same
    // reason as `restaurant_members.role_id`; deleting a member with orders is blocked by the service.
    courierMemberId: text("courier_member_id").references(() => restaurantMembers.id, { onDelete: "no action" }),
    // Exact time the order went out and was delivered; both `NULL` for orders older than 0012.
    sentAt: integer("sent_at", { mode: "timestamp_ms" }),
    deliveredAt: integer("delivered_at", { mode: "timestamp_ms" }),
    // Exact time it was marked paid (cash drawer change 14b). `NULL` for orders older than 0014.
    paidAt: integer("paid_at", { mode: "timestamp_ms" }),
    // Cash session it entered; `NULL` when it was paid without an open cash.
    cashSessionId: text("cash_session_id").references(() => cashSessions.id, { onDelete: "set null" }),
    // When and by whom "Ingresar a la caja" was used (delivery cash and split orders).
    settledAt: integer("settled_at", { mode: "timestamp_ms" }),
    settledByMemberId: text("settled_by_member_id").references(() => restaurantMembers.id, { onDelete: "set null" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("orders_restaurant_number_unique").on(t.restaurantId, t.number),
    uniqueIndex("orders_restaurant_token_unique").on(t.restaurantId, t.clientToken),
    index("orders_restaurant_status_number_idx").on(t.restaurantId, t.status, t.number),
    index("orders_restaurant_created_idx").on(t.restaurantId, t.createdAt),
    index("orders_customer_idx").on(t.customerId),
    index("orders_restaurant_customer_created_idx").on(t.restaurantId, t.customerId, t.createdAt),
    index("orders_restaurant_courier_status_idx").on(t.restaurantId, t.courierMemberId, t.status),
    index("orders_restaurant_delivered_idx").on(t.restaurantId, t.deliveredAt),
    index("orders_restaurant_cash_session_idx").on(t.restaurantId, t.cashSessionId),
    index("orders_restaurant_settled_idx").on(t.restaurantId, t.settledAt),
    index("orders_promo_code_phone_idx").on(t.promoCodeId, t.customerPhone),
  ],
);

// Order line items snapshot.
export const orderItems = sqliteTable(
  "order_items",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    productId: text("product_id").references(() => products.id, { onDelete: "set null" }),
    variantId: text("variant_id"),
    position: integer("position").notNull(),
    name: text("name").notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    quantity: integer("quantity").notNull(),
    optionsJson: text("options_json"),
    notes: text("notes"),
  },
  (t) => [index("order_items_order_idx").on(t.orderId)],
);

// Messages the store keeps for each order status change, one per fulfillment and destination status.
// `fulfillment = takeaway` never has a `sent` row (a takeaway order is not sent).
export const orderMessageTemplates = sqliteTable(
  "order_message_templates",
  {
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    fulfillment: text("fulfillment").notNull(),
    targetStatus: text("target_status").notNull(),
    body: text("body").notNull(),
    /** Off: the change of status sends nothing and offers no "Avisar". */
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.restaurantId, t.fulfillment, t.targetStatus] })],
);

export type OrderMessageTemplateRow = typeof orderMessageTemplates.$inferSelect;

// WhatsApp connection of a local (1:1, change 17b). `access_token_enc` is AES-GCM ciphertext; it is
// cleared on disconnect. `status` is `connected`, `disconnected` or `error`.
export const whatsappConnections = sqliteTable(
  "whatsapp_connections",
  {
    restaurantId: text("restaurant_id")
      .primaryKey()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    wabaId: text("waba_id").notNull(),
    phoneNumberId: text("phone_number_id").notNull(),
    displayPhone: text("display_phone").notNull(),
    displayName: text("display_name").notNull(),
    accessTokenEnc: text("access_token_enc"),
    tokenExpiresAt: integer("token_expires_at", { mode: "timestamp_ms" }),
    status: text("status").notNull().default("connected"),
    statusDetail: text("status_detail"),
    businessVerified: integer("business_verified", { mode: "boolean" }).notNull().default(false),
    coexistence: integer("coexistence", { mode: "boolean" }).notNull().default(false),
    autoSend: integer("auto_send", { mode: "boolean" }).notNull().default(true),
    connectedAt: integer("connected_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("whatsapp_connections_phone_number_id_unique").on(t.phoneNumberId)],
);

export type WhatsappConnectionRow = typeof whatsappConnections.$inferSelect;

// WhatsApp linked by QR (1:1, spec 29a). The session itself lives in `apps/whatsapp`; here is only what the API
// needs to choose the provider. `status` is `linking`, `connected`, `disconnected` or `restricted`.
export const whatsappSessions = sqliteTable(
  "whatsapp_sessions",
  {
    restaurantId: text("restaurant_id")
      .primaryKey()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    // Entry of `WHATSAPP_QR_SERVERS` that keeps the connection open.
    serverId: text("server_id").notNull(),
    phone: text("phone"),
    status: text("status").notNull(),
    statusDetail: text("status_detail"),
    autoSend: integer("auto_send", { mode: "boolean" }).notNull().default(true),
    connectedAt: integer("connected_at", { mode: "timestamp_ms" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("whatsapp_sessions_connected_phone_unique")
      .on(t.phone)
      .where(sql`${t.status} = 'connected'`),
    index("whatsapp_sessions_server_idx").on(t.serverId),
  ],
);

export type WhatsappSessionRow = typeof whatsappSessions.$inferSelect;

// One notice per order and destination status. The unique key is the idempotency of the notifier.
export const orderNotifications = sqliteTable(
  "order_notifications",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    targetStatus: text("target_status").notNull(),
    channel: text("channel").notNull(),
    status: text("status").notNull(),
    body: text("body").notNull(),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    waMessageId: text("wa_message_id"),
    // Last time "Avisar" opened WhatsApp with the text (spec 29a).
    openedAt: integer("opened_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("order_notifications_order_target_unique").on(t.orderId, t.targetStatus),
    index("order_notifications_restaurant_status_idx").on(t.restaurantId, t.status),
    index("order_notifications_wa_message_idx").on(t.waMessageId),
  ],
);

export type OrderNotificationRow = typeof orderNotifications.$inferSelect;

// Bell of the admin (spec 29a): one open row per type and order. `type` is `whatsapp_disconnected` or
// `order_notice_failed`; `order_id` is null when it does not apply. The daily cron deletes old rows.
export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    orderId: text("order_id").references(() => orders.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    // Two indexes because SQLite treats every null `order_id` as different.
    uniqueIndex("notifications_open_order_unique")
      .on(t.orderId, t.type)
      .where(sql`${t.resolvedAt} is null and ${t.orderId} is not null`),
    uniqueIndex("notifications_open_local_unique")
      .on(t.restaurantId, t.type)
      .where(sql`${t.resolvedAt} is null and ${t.orderId} is null`),
    index("notifications_restaurant_created_idx").on(t.restaurantId, t.createdAt),
    index("notifications_created_idx").on(t.createdAt),
    index("notifications_order_idx").on(t.orderId),
  ],
);

// When each user last opened the bell of a locale: what was created later is unread.
export const notificationReads = sqliteTable(
  "notification_reads",
  {
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    lastOpenedAt: integer("last_opened_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.restaurantId, t.userId] })],
);

// Fixed-window request counters of the public endpoints that cost money (address search). One row
// per key (e.g. `places:<slug>:<ip>`); `window_start` is the epoch ms the current window began.
// Rows of past windows are deleted as new requests arrive.
export const rateLimits = sqliteTable(
  "rate_limits",
  {
    key: text("key").primaryKey(),
    windowStart: integer("window_start").notNull(),
    count: integer("count").notNull(),
  },
  (t) => [index("rate_limits_window_start_idx").on(t.windowStart)],
);

export type CategoryRow = typeof categories.$inferSelect;
export type NewCategoryRow = typeof categories.$inferInsert;
export type ProductRow = typeof products.$inferSelect;
export type NewProductRow = typeof products.$inferInsert;
export type ProductVariantRow = typeof productVariants.$inferSelect;
export type NewProductVariantRow = typeof productVariants.$inferInsert;
export type AddonGroupRow = typeof addonGroups.$inferSelect;
export type NewAddonGroupRow = typeof addonGroups.$inferInsert;
export type AddonRow = typeof addons.$inferSelect;
export type NewAddonRow = typeof addons.$inferInsert;
export type ProductAddonGroupRow = typeof productAddonGroups.$inferSelect;
export type CustomerRow = typeof customers.$inferSelect;
export type NewCustomerRow = typeof customers.$inferInsert;
export type CustomerTagRow = typeof customerTags.$inferSelect;
export type NewCustomerTagRow = typeof customerTags.$inferInsert;
export type CustomerAddressRow = typeof customerAddresses.$inferSelect;
export type NewCustomerAddressRow = typeof customerAddresses.$inferInsert;
export type DeliveryZoneRow = typeof deliveryZones.$inferSelect;
export type NewDeliveryZoneRow = typeof deliveryZones.$inferInsert;
export type PromoCodeRow = typeof promoCodes.$inferSelect;
export type OrderDbRow = typeof orders.$inferSelect;
export type NewOrderDbRow = typeof orders.$inferInsert;
export type OrderItemDbRow = typeof orderItems.$inferSelect;
export type NewOrderItemDbRow = typeof orderItems.$inferInsert;

// Roles of an owner account. The system role ("Dueño", `is_system = 1`) is created with the account,
// belongs to its owner and grants everything without rows in `role_permissions`. Names are unique
// per account ignoring case (ASCII only, as `lower()` in SQLite); the schema layer also rejects
// the reserved owner name in any casing.
export const roles = sqliteTable(
  "roles",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => ownerAccounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    isSystem: integer("is_system", { mode: "boolean" }).notNull().default(false),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("roles_account_name_unique").on(t.accountId, sql`lower(${t.name})`)],
);

export type RoleRow = typeof roles.$inferSelect;
export type NewRoleRow = typeof roles.$inferInsert;

// One row per permission key a role grants (the catalog lives in `@menucito/shared`, so a key that
// is no longer in the catalog is ignored when read). No rows for the system role.
export const rolePermissions = sqliteTable(
  "role_permissions",
  {
    roleId: text("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permission: text("permission").notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permission] })],
);

// People with access to an owner account, the owner included (`is_owner = 1`, `all_locales = 1`).
// One membership per user (`UNIQUE(user_id)`): a person belongs to a single account.
// A role cannot be deleted while a member uses it. The FK is `NO ACTION` (checked when the statement ends),
// not `RESTRICT` (checked per row): deleting an account or an owner cascades to both its roles and its
// members, and `RESTRICT` would fail depending on which table the cascade reaches first.
export const restaurantMembers = sqliteTable(
  "restaurant_members",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => ownerAccounts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: "cascade" }),
    roleId: text("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "no action" }),
    firstName: text("first_name").notNull(),
    // Empty only for owners backfilled from a single-word account name.
    lastName: text("last_name").notNull(),
    // E.164 (`+5491112345678`).
    phone: text("phone"),
    isOwner: integer("is_owner", { mode: "boolean" }).notNull().default(false),
    isCourier: integer("is_courier", { mode: "boolean" }).notNull().default(false),
    // Hidden support member created on demand for Sale Comanda operator (spec 27).
    isSupport: integer("is_support", { mode: "boolean" }).notNull().default(false),
    allLocales: integer("all_locales", { mode: "boolean" }).notNull().default(false),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    // Set when a plan downgrade deactivated the member (spec 25); an upgrade reactivates these, oldest first.
    planPausedAt: integer("plan_paused_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("restaurant_members_account_active_idx").on(t.accountId, t.active)],
);

export type MemberRow = typeof restaurantMembers.$inferSelect;
export type NewMemberRow = typeof restaurantMembers.$inferInsert;

// Which locales a member can access when `all_locales = false`.
export const memberRestaurants = sqliteTable(
  "member_restaurants",
  {
    memberId: text("member_id")
      .notNull()
      .references(() => restaurantMembers.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.memberId, t.restaurantId] }),
    index("member_restaurants_restaurant_idx").on(t.restaurantId),
  ],
);

// One cash session per restaurant at a time (partial unique index), no separate "cash drawers" table.
// The names of who opened and closed are copied so the history reads after a member is deleted.
export const cashSessions = sqliteTable(
  "cash_sessions",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    openedAt: integer("opened_at", { mode: "timestamp_ms" }).notNull(),
    openingCashCents: integer("opening_cash_cents").notNull(),
    openingTransferCents: integer("opening_transfer_cents").notNull().default(0),
    closedAt: integer("closed_at", { mode: "timestamp_ms" }),
    countedCashCents: integer("counted_cash_cents"),
    expectedCashCents: integer("expected_cash_cents"),
    differenceCents: integer("difference_cents"),
    countedTransferCents: integer("counted_transfer_cents"),
    expectedTransferCents: integer("expected_transfer_cents"),
    transferDifferenceCents: integer("transfer_difference_cents"),
    closeNote: text("close_note"),
    openedByMemberId: text("opened_by_member_id").references(() => restaurantMembers.id, { onDelete: "set null" }),
    openedByName: text("opened_by_name").notNull(),
    closedByMemberId: text("closed_by_member_id").references(() => restaurantMembers.id, { onDelete: "set null" }),
    closedByName: text("closed_by_name"),
  },
  (t) => [
    uniqueIndex("cash_sessions_one_open_per_restaurant")
      .on(t.restaurantId)
      .where(sql`${t.closedAt} is null`),
    index("cash_sessions_restaurant_opened_idx").on(t.restaurantId, t.openedAt),
  ],
);

export type CashSessionRow = typeof cashSessions.$inferSelect;
export type NewCashSessionRow = typeof cashSessions.$inferInsert;

// Every movement of a cash session. A "Dividir pago" movement is two rows sharing `group_id`
// (`cash` + `transfer`); automatic split incomes are `order_split_income` rows tied to their order.
export const cashMovements = sqliteTable(
  "cash_movements",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => cashSessions.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    method: text("method").notNull(),
    amountCents: integer("amount_cents").notNull(),
    comment: text("comment"),
    groupId: text("group_id").notNull(),
    orderId: text("order_id").references(() => orders.id, { onDelete: "set null" }),
    courierMemberId: text("courier_member_id").references(() => restaurantMembers.id, { onDelete: "set null" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    createdByMemberId: text("created_by_member_id").references(() => restaurantMembers.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull(),
    editedByName: text("edited_by_name"),
    editedAt: integer("edited_at", { mode: "timestamp_ms" }),
    voidedByName: text("voided_by_name"),
    voidedAt: integer("voided_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("cash_movements_session_created_idx").on(t.sessionId, t.createdAt),
    index("cash_movements_group_idx").on(t.groupId),
    index("cash_movements_order_idx").on(t.orderId),
  ],
);

export type CashMovementRow = typeof cashMovements.$inferSelect;
export type NewCashMovementRow = typeof cashMovements.$inferInsert;

// Close snapshot of one method: written once, in the same batch as `closed_at`, and never recomputed.
export const cashSessionTotals = sqliteTable(
  "cash_session_totals",
  {
    sessionId: text("session_id")
      .notNull()
      .references(() => cashSessions.id, { onDelete: "cascade" }),
    method: text("method").notNull(),
    salesCount: integer("sales_count").notNull(),
    salesCents: integer("sales_cents").notNull(),
    incomeCount: integer("income_count").notNull(),
    incomeCents: integer("income_cents").notNull(),
    expenseCount: integer("expense_count").notNull(),
    expenseCents: integer("expense_cents").notNull(),
    tipCount: integer("tip_count").notNull(),
    tipCents: integer("tip_cents").notNull(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.method] })],
);

export type CashSessionTotalsRow = typeof cashSessionTotals.$inferSelect;

// Mercado Pago subscription (preapproval) of an owner account (change 21c). At most one open
// (pending/authorized/paused) per account; cancelled ones stay for the history and the paid period.
export const subscriptions = sqliteTable(
  "subscriptions",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => ownerAccounts.id, { onDelete: "cascade" }),
    mpPreapprovalId: text("mp_preapproval_id").notNull().unique(),
    // `basic` or `pro`.
    plan: text("plan").notNull(),
    // `monthly` or `annual`.
    cycle: text("cycle").notNull(),
    amountCents: integer("amount_cents").notNull(),
    // `pending`, `authorized`, `paused` or `cancelled`.
    status: text("status").notNull(),
    paidUntil: integer("paid_until", { mode: "timestamp_ms" }),
    cancelRequestedAt: integer("cancel_requested_at", { mode: "timestamp_ms" }),
    // Set when the last charge was rejected; cleared by the next approved one.
    lastPaymentRejectedAt: integer("last_payment_rejected_at", { mode: "timestamp_ms" }),
    // The "Pro por vencer" email of a cancelled subscription went out (sent once).
    expiryNoticeSentAt: integer("expiry_notice_sent_at", { mode: "timestamp_ms" }),
    // Scheduled downgrade (change 26): the next approved charge moves the account to this plan.
    nextPlan: text("next_plan"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("subscriptions_account_idx").on(t.accountId),
    uniqueIndex("subscriptions_account_open_unique")
      .on(t.accountId)
      .where(sql`${t.status} IN ('pending', 'authorized', 'paused')`),
  ],
);

export type SubscriptionRow = typeof subscriptions.$inferSelect;

// Charges of a subscription, idempotent by Mercado Pago's authorized payment id.
export const subscriptionPayments = sqliteTable(
  "subscription_payments",
  {
    id: text("id").primaryKey(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => subscriptions.id, { onDelete: "cascade" }),
    mpPaymentId: text("mp_payment_id").notNull().unique(),
    amountCents: integer("amount_cents").notNull(),
    // Mercado Pago payment status: `approved`, `rejected`, ...
    status: text("status").notNull(),
    paidAt: integer("paid_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("subscription_payments_subscription_idx").on(t.subscriptionId)],
);

export type SubscriptionPaymentRow = typeof subscriptionPayments.$inferSelect;

// Upgrade of an active subscription (change 26): a one-time Mercado Pago payment (Checkout Pro) of the
// prorated difference. Its id is the preference's `external_reference`.
export const planChanges = sqliteTable(
  "plan_changes",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => ownerAccounts.id, { onDelete: "cascade" }),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => subscriptions.id, { onDelete: "cascade" }),
    toPlan: text("to_plan").notNull(),
    amountCents: integer("amount_cents").notNull(),
    mpPreferenceId: text("mp_preference_id"),
    initPoint: text("init_point"),
    mpPaymentId: text("mp_payment_id"),
    // `pending`, `approved` or `cancelled`.
    status: text("status").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("plan_changes_account_idx").on(t.accountId), index("plan_changes_status_idx").on(t.status)],
);

export type PlanChangeRow = typeof planChanges.$inferSelect;

// Manual off-platform plan payments recorded by the superadmin (spec 27).
export const manualPayments = sqliteTable(
  "manual_payments",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => ownerAccounts.id, { onDelete: "cascade" }),
    plan: text("plan").notNull(),
    extraLocales: integer("extra_locales").notNull().default(0),
    periodStart: integer("period_start", { mode: "timestamp_ms" }).notNull(),
    paidUntil: integer("paid_until", { mode: "timestamp_ms" }).notNull(),
    method: text("method").notNull(),
    amountCents: integer("amount_cents"),
    note: text("note"),
    createdByEmail: text("created_by_email").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("manual_payments_account_idx").on(t.accountId)],
);

export type ManualPaymentRow = typeof manualPayments.$inferSelect;
export type NewManualPaymentRow = typeof manualPayments.$inferInsert;

// Cross-domain support handoff grants and active 2h support sessions (spec 27).
export const supportSessions = sqliteTable(
  "support_sessions",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => ownerAccounts.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    actorEmail: text("actor_email").notNull(),
    grantTokenHash: text("grant_token_hash").notNull().unique(),
    grantExpiresAt: integer("grant_expires_at", { mode: "timestamp_ms" }).notNull(),
    sessionId: text("session_id").references(() => session.id, { onDelete: "set null" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("support_sessions_account_idx").on(t.accountId),
    index("support_sessions_session_idx").on(t.sessionId),
  ],
);

export type SupportSessionRow = typeof supportSessions.$inferSelect;
export type NewSupportSessionRow = typeof supportSessions.$inferInsert;

// Append-only audit log of every operator action in the panel or in support mode (spec 27).
export const superadminAudit = sqliteTable(
  "superadmin_audit",
  {
    id: text("id").primaryKey(),
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
    origin: text("origin").notNull(),
    actorEmail: text("actor_email").notNull(),
    accountId: text("account_id").notNull(),
    restaurantId: text("restaurant_id"),
    supportSessionId: text("support_session_id"),
    action: text("action").notNull(),
    label: text("label").notNull(),
    detail: text("detail"),
    result: text("result").notNull(),
    status: integer("status").notNull(),
  },
  (t) => [
    index("superadmin_audit_account_at_idx").on(t.accountId, t.at),
    index("superadmin_audit_at_idx").on(t.at),
  ],
);

export type SuperadminAuditRow = typeof superadminAudit.$inferSelect;
export type NewSuperadminAuditRow = typeof superadminAudit.$inferInsert;
