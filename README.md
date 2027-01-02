# Menucito

Monorepo (pnpm + Turborepo):

- `apps/api` - Hono on Cloudflare Workers, Better Auth, Drizzle, D1 (SQLite), R2 (media), Zod.
- `apps/admin` - React + Vite + TypeScript, Tailwind, shadcn/ui-style components, TanStack Query, React Hook Form, react-router.
- `apps/web` - Astro (SSR on Cloudflare through `@astrojs/cloudflare`), the public site: placeholder landing at `/` the diner's menu at `/<slug>` and the order detail at `/<slug>/pedido`. Server-rendered HTML with small Preact islands (cart, ingredient sheet, order form).
- `apps/whatsapp` - Node service that keeps the numbers linked by QR open (Baileys). It cannot run on Workers.
- `packages/shared` - Zod schemas and pure helpers shared by both apps (auth forms, restaurant: slug rules, Argentine WhatsApp normalization, media limits, catalog schemas, ARS price parsing/formatting, plan limits).

Docs and specs: `docs/changes/` (current change: `17b-integraciones-whatsapp.md`). `Menucito/` is the Obsidian vault.

## Requirements

- Node.js 22+
- pnpm 12 (`npm i -g pnpm`)

## Setup

```bash
pnpm install

# API secrets (local). .dev.vars is gitignored.
cp apps/api/.dev.vars.example apps/api/.dev.vars
# Fill BETTER_AUTH_SECRET:  openssl rand -base64 32
# BETTER_AUTH_URL must be http://localhost:5173 (the browser origin, see "How local dev works").
# EMAIL_FROM=onboarding@resend.dev

# Create the local D1 tables (stored in apps/api/.wrangler, no Cloudflare account needed)
pnpm --filter @menucito/api db:migrate:local
```

## Run

Three terminals:

```bash
pnpm --filter @menucito/api dev      # API on http://localhost:8787 (wrangler dev --local)
pnpm --filter @menucito/admin dev    # Admin on http://localhost:5173
pnpm --filter @menucito/web dev      # Public site on http://localhost:4321
```

Open http://localhost:5173 for the panel and http://localhost:4321/<slug> for a restaurant's public menu (the web app needs the API running; `/` does not).

To make the "Tu link" of the admin's "Resumen" point to the local web app, start the admin with `VITE_PUBLIC_BASE=localhost:4321` (for example in `apps/admin/.env.local`, which is gitignored). The link uses `http://` for `localhost` and `127.0.0.1`, `https://` otherwise.

Node.js note: Astro 7.4 and later require Node 22.22+, so `apps/web` pins Astro `~7.3.8` and `@astrojs/cloudflare` `~14.3.4`, which work on Node 22.12+. Raise both when the team moves to a newer Node 22.

### How local dev works

The admin Vite server proxies `/api` to `http://localhost:8787`, so the browser only talks to `http://localhost:5173`. Cookies are first-party and `BETTER_AUTH_URL` is `http://localhost:5173`. Google's redirect URI is therefore `http://localhost:5173/api/auth/callback/google`.

### Emails without Resend

If `RESEND_API_KEY` is empty, emails are NOT sent. They are logged in the API terminal, for example:

```
[email:dev] {"to":"you@example.com","subject":"Confirmá tu email","link":"http://localhost:5173/api/auth/verify-email?token=..."}
```

Copy the `link` into your browser to verify the email or reset the password.

### Google button without credentials

If `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are empty, the Google provider is not registered and the button shows an error. Email/password works regardless.

## Quality checks

```bash
pnpm lint
pnpm typecheck
pnpm build
pnpm test      # Vitest: shared helpers, admin and web helpers, and the API in the Workers runtime (in-memory D1 and R2)
# or everything: pnpm turbo lint typecheck test build
```

## API

Own endpoints follow a layered architecture in `apps/api/src`: `routes/` (Hono, Zod validation, JSON) -> `services/` (business rules, domain errors) -> `repositories/` (Drizzle/D1), plus `storage/` (R2, used only by services) and `middleware/require-session.ts`. The tenant (owner) always comes from the session, never from the request body. Errors use the body `{"error": {"code", "message"}}`.

| Method and path | Response |
| --- | --- |
| `GET /api/restaurants/me` | 200 active locale plus `access: {memberId, isOwner, isCourier, active, role: {id, name, active}, permissions}`, `locales: [{id, name, slug, logoUrl, paused}]` (accessible locales, ordered by creation date), `account: {plan, maxLocales, localesCount, localesUsage: {used, max, canAdd}}` (paused locales do not count as used), `paused` (the active locale is paused: every write answers 403 `LOCAL_PAUSED` except the plan switch, account routes and closing an open cash session) and `isOwner`. 403 `NO_LOCALES` when a member has no locales assigned; 404 `RESTAURANT_NOT_FOUND` when the user has no account or `X-Restaurant-Id` is not accessible |
| `GET /api/restaurants/slug-available?slug=` | 200 `{available, reason?: "invalid" | "reserved" | "taken"}` |
| `POST /api/restaurants` | Onboarding (no account yet): body `{name, slug, whatsapp, delivery, takeaway}` creates the `owner_accounts`, first locale, system "Dueño" role and owner member. Existing owner: body `{name, slug, whatsapp, copyFrom?: {restaurantId, items}}` creates an additional locale in the account (`delivery`/`takeaway` default to `true`, optionally one-shot copying any of `menu`, `hours`, `appearance`, `payments`, `orderSettings`, `deliveryZones`, `customerTags` with fresh R2 keys); 403 `OWNER_ONLY` for staff, 403 `PLAN_LIMIT` (`limit: "locales"` or `"products"`), 404 `RESTAURANT_NOT_FOUND` for a foreign `copyFrom`. 201 restaurant, 409 `SLUG_TAKEN`, 422 `VALIDATION_ERROR` |
| `PUT /api/restaurants/me/logo` | multipart/form-data, field `file` (WebP, max 1 MB); 200 `{logoUrl}`, 413 `FILE_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE`, 404 `RESTAURANT_NOT_FOUND` |
| `DELETE /api/restaurants/me/logo` | 204 (also when there is no logo) |
| `PATCH /api/restaurants/me/appearance` | body with at least one of `{description?, bgColor?, primaryColor?}` (colors are `#RGB`/`#RRGGBB`, with or without `#`, stored as `#RRGGBB` uppercase; `null` goes back to the default). `description` is whitespace-normalized, max 120 characters, empty is valid. 200 restaurant, 403 `PLAN_FEATURE` if the body has any color key (even `null`) and the plan lacks `customColors`, 404 `RESTAURANT_NOT_FOUND`, 422 `VALIDATION_ERROR` (bad format, empty body, or the resulting pair gives the primary color less than 3:1 contrast against the background) |
| `GET /api/restaurants/me/settings` | 200 store settings: `{acceptingOrders, acceptOrdersOutsideHours, minOrderCents, shippingCents, paymentMethods: [{method: "cash" \| "transfer" \| "split", enabled, alias, holderName}]}` |
| `PATCH /api/restaurants/me/settings` | body with subset of store settings; 200 settings (plus `splitDisabled: true` when disabling cash or transfer turned split off), 404, 422 `VALIDATION_ERROR` (at least one of cash/transfer, split only with both, and if `transfer` stays enabled its alias and holder are required) |
| `POST /api/public/menus/:slug/orders` | Public, CORS enabled for `WEB_ORIGINS`. Body `{clientOrderId, customer: {name, phone, address?}, fulfillment, paymentMethod: "cash" \| "transfer" \| "split", splitCashCents?, cashTenderedCents?, expectedTotalCents, tipCents?, items: [{productId, quantity, choices?}]}`. Recalculates total from DB (products + shipping + tip), creates or deduplicates customer by `phone`, throttles customer to 3 active orders, sequential `#number`, idempotent via `clientOrderId`. `tipCents` is an integer, a multiple of 100 (whole pesos), between 0 and $50.000, and only allowed on a `delivery` order paid by `transfer` or `split`. `split` needs `0 < splitCashCents < total` and a store with cash and transfer enabled (422 `VALIDATION_ERROR` otherwise); `cashTenderedCents` is optional, at most $10.000.000 and not below the cash part. 201 `{order, whatsappUrl, payment}`, 409 `STORE_PAUSED` / `PRICE_CHANGED` / `PRODUCT_UNAVAILABLE`, 429 `ORDER_THROTTLED`. Rate limit 10/min per IP |
| `GET /api/orders` | Owner orders listing. Query params: `status`, `fulfillment`, `paymentMethod` (`cash`, `transfer` or `split`), `paymentStatus`, `cashSessionId`, `settled` (`true`/`false`), `from`, `to`, `dateField` (`created`, the default, `updated`, or `delivered`: the timestamp `from`/`to` filter on), `limit`, `before`. Dates in `America/Argentina/Buenos_Aires`. 200 `{orders: OrderSummary[], nextBefore: string \| null}`; each order carries `source` (`web`, `local` or `whatsapp`), `notes`, `splitCashCents`, `cashTenderedCents`, `paymentBreakdown`, `paidAt`, `cashSessionId`, `settledAt`, its `courier` (`{memberId, firstName, lastName} \| null`) and, for WhatsApp notices, `whatsappOptIn`, `whatsappWindowOpen` and `pendingNotice` (`{status: "failed" \| "pending_manual", body, openedAt} \| null`: the notice of the current status that did not go out, behind "Avisar"; `null` when the customer opted out) |
| `POST /api/orders` | `orders.create`. Body `{items, customer: {name, phone, address?}, fulfillment, paymentMethod, splitCashCents?, cashTenderedCents?, source: "local" \| "whatsapp", notes?, markPaid?, whatsappConsent?, clientOrderId, expectedTotalCents, tipCents?, delivery?}`: an employee loads a counter or WhatsApp order. Phone is required for every source (change 17a); `whatsappConsent` (default `false`) stores the customer's WhatsApp permission. The customer is upserted by phone: the latest name wins, a consent stamps `whatsapp_opt_in_at` and a missing one never clears it. Web orders always carry consent (`web`). Skips pause, opening hours and the phone throttle; keeps fulfillment, payment method, prices, shipping, minimum, split and tip rules. `markPaid` marks it paid after inserting (it enters the open cash with the same rules as `PATCH /api/orders/:id/payment`); if that fails, 201 with `paymentError` and the order stays pending. 201 `OrderDetail`, 200 with the stored order when `clientOrderId` repeats, 409 `PRICE_CHANGED` / `PRODUCT_UNAVAILABLE` / `FULFILLMENT_NOT_OFFERED` / `PAYMENT_METHOD_NOT_ACCEPTED` / `BELOW_MINIMUM`, 422 `OUT_OF_COVERAGE` / `VALIDATION_ERROR` |
| `GET /api/orders/:id` | Owner order detail with items snapshot, ingredient choices, customer information, `source`, `notes`, `courier`, `sentAt`, `deliveredAt`, `paidAt`, `cashSessionId`, `settledAt`, `tipCents`, `splitCashCents`, `cashTenderedCents` and `paymentBreakdown`. Also `whatsappOptIn` and `whatsappWindowOpen`, the same decision the board uses for the WhatsApp hand-off; 200 `OrderDetail`, 404 `ORDER_NOT_FOUND` |
| `GET /api/orders/whatsapp-config` | `orders.view`. `{available, connected, autoSend, templates}`: what the orders screen needs to decide whether a status change opens WhatsApp Web. `templates` is the list of `order_message_templates` |
| `GET /api/orders/:id/notifications` | `orders.view`. 200 `{notifications: [{id, targetStatus, channel, status, body, errorCode, errorMessage, waMessageId, createdAt, updatedAt}]}`, newest first (change 17b) |
| `POST /api/orders/:id/notifications/:notificationId/retry` | `orders.status`. Sends the notice again through Meta, re-deciding the channel (free text with the window open, `pending_manual` with it closed). 200 notice, 404 `ORDER_NOT_FOUND` / `NOTIFICATION_NOT_FOUND` |
| `POST /api/orders/:id/notifications/open` | `orders.status`, plan with `customers`. "Avisar" opened WhatsApp with the text of the current status: stores `openedAt` and keeps the notice pending. 200 notice, 404 `ORDER_NOT_FOUND` / `NOTIFICATION_NOT_FOUND`, 409 `CUSTOMER_OPTED_OUT` |
| `GET /api/notifications` | Any member. The bell: up to 30 WhatsApp problems of the active locale, newest first, filtered by permission (`whatsapp_disconnected` needs `integrations.edit`, `order_notice_failed` needs `orders.status`). 200 `{notifications, unread}` |
| `POST /api/notifications/read` | Any member. The user opened the bell: `unread` goes back to zero for that user. 200 like the GET |
| `GET /api/orders/places/search?q=&session=` | `orders.create`. Address suggestions for the "Nuevo pedido" popup (Google Places, biased to the store); 503 `MAPS_UNAVAILABLE` |
| `GET /api/orders/places/:placeId?session=` | `orders.create`. The chosen address with its coordinates; 404 `PLACE_NOT_FOUND`, 503 `MAPS_UNAVAILABLE` |
| `POST /api/orders/delivery-quote` | `orders.create`. Body `{lat, lng, subtotalCents}`: the same shipping quote as the public menu, with the session's store. 200 `{covered, shippingCents, minOrderCents}`; 409 `DELIVERY_ZONES_DISABLED` when the store uses a flat price |
| `GET /api/order-messages` | `orders.settings`. 200 `{templates: [{fulfillment: "delivery" \| "takeaway", targetStatus, body, enabled}]}` with the messages kept for each status change |
| `PUT /api/order-messages` | `orders.settings`. Body `{templates}`: replaces all messages of the local in one batch. Blank bodies are dropped (the default message of `DEFAULT_ORDER_MESSAGES` is sent instead) unless `enabled` is `false`, which turns that notice off (nothing is sent and "Avisar" is not offered), and `takeaway` + `sent` is rejected. 200 like the GET, 422 on repeated pairs, more than 9 rows or a body over 1000 characters |
| `PATCH /api/orders/:id/status` | Transitions order status forward, skipping steps allowed: `new` -> `preparing` -> `ready` -> `sent` -> `delivered` for delivery orders, the same without `sent` for takeaway ones (sending a takeaway order is 409 `INVALID_TRANSITION`; `sent` also needs an assigned courier, 409 `COURIER_REQUIRED`). `cancelled` from any active status (`new`, `preparing`, `ready`, `sent`); `delivered` and `cancelled` are final. Delivering stamps `delivered_at` and, for a cash or split order, marks it `paid` with `paid_at` in the same write; a delivery cash order stays out of the cash until "Ingresar a la caja". Cancelling while its cash is open removes it from the open totals and deletes its automatic split incomes. Body `{status, expectedStatus}` (optimistic lock); 200 `OrderDetail`, 409 `CONCURRENT_MODIFICATION`, 422 |
| `POST /api/orders/:id/assign` | `orders.assign`. Body `{courierMemberId}`: an active courier of the local. A `ready` delivery order becomes `sent` with `sent_at`; a `sent` order changes courier keeping `sent_at`. 200 `OrderDetail`, 404 `ORDER_NOT_FOUND`, 409 `CONCURRENT_MODIFICATION`, 422 (not a courier of this local, inactive, takeaway or wrong status) |
| `PATCH /api/orders/:id/payment` | Updates payment status (`pending` \| `paid`). Marking paid enters the open cash when the money lands there: any transfer, and cash or split takeaway. Delivery cash and split orders stay to settle until "Ingresar a la caja". Without an open cash the order is still paid and says "Cobrado sin caja abierta". Returning a paid order to pending is 409 `ORDER_SETTLED` when it entered a cash (undo the settlement first) and 409 `CASH_SESSION_CLOSED` when its cash is closed. Body `{paymentStatus}`; 200 `OrderDetail`, 422 |
| `PATCH /api/orders/:id/payment-method` | `orders.payment`. Body `{paymentMethod, splitCashCents?, cashTenderedCents?, expectedStatus}`. Changes the method, the cash part and the tendered amount while the order is not paid, delivered, cancelled nor entered in a cash drawer. In a split the cash part stays below `total - tip` (the tip always goes by transfer). Moving to `cash` drops the tip and recalculates the total. 200 `OrderDetail`, 404 `ORDER_NOT_FOUND`, 409 `PAYMENT_LOCKED` (paid or in a drawer), 409 `CONCURRENT_MODIFICATION`, 409 `INVALID_TRANSITION` (delivered or cancelled), 422 |
| `GET /api/orders/export` | Exports orders matching filters as CSV, including the `Repartidor`, `Propina`, `Efectivo`, `Transferencia`, `Abona con`, `Vuelto`, `Origen` and `Comentario` columns. Includes UTF-8 BOM, semicolon delimiter, comma decimal separator, and Excel formula injection protection; 200 `text/csv` |
| `GET /api/cash-sessions/current` | `cash.view`. 200 `{session, totals, movements, openingSuggestionCents, openingTransferSuggestionCents, chargedWithoutCashToday, toSettle, courierAccounts, onTheStreet, storeClosed, lastClosed}`. Without `cash.expected` the expected and the cash and transfer totals come as `null` (blind close); sales and movements are still visible. `session` is `null` when no cash is open; `openingSuggestionCents` and `openingTransferSuggestionCents` are the previous closing count and account balance. Delivery cash and split orders appear in `toSettle` grouped by courier, with the change they carry |
| `POST /api/cash-sessions` | `cash.open`. Body `{openingCashCents, openingTransferCents}`; 201 session. 409 `CASH_SESSION_ALREADY_OPEN` (partial unique index per restaurant), 403 `PLAN_FEATURE` without `cashRegister`, 422 |
| `POST /api/cash-sessions/current/movements` | `cash.movements`. Body `{kind: "income" \| "expense" \| "courier_payment", method: "cash" \| "transfer" \| "split", amountCents?, cashCents?, transferCents?, courierMemberId?, comment?}`. A split is two rows (cash + transfer) shown as one; a courier payment needs an active courier and cannot be split. 201, 409 `NO_OPEN_CASH_SESSION`, 422 |
| `PATCH /api/cash-sessions/current/movements/:id` | `cash.movements`. Same amount fields as creation. 200, 409 `NO_OPEN_CASH_SESSION` / `CASH_SESSION_CLOSED` / `MOVEMENT_LOCKED` (automatic split incomes and change rows are not editable), 404 `CASH_MOVEMENT_NOT_FOUND`, 422 |
| `POST /api/cash-sessions/current/movements/:id/void` | `cash.movements`. Marks the movement voided (it stays in the history); 200, 409 `NO_OPEN_CASH_SESSION` / `CASH_SESSION_CLOSED` / `MOVEMENT_LOCKED`, 404 |
| `POST /api/cash-sessions/current/settlements` | `cash.settle`. Body `{orderIds: string[], changeBackCents?}`. Enters delivered cash or split orders; a split creates one `order_split_income` per part ("Ingreso Pedido #N - Efectivo/Transferencia"), never a sale. 201, 409 `NO_OPEN_CASH_SESSION`, 422 for a foreign, not delivered or already settled order |
| `DELETE /api/cash-sessions/current/settlements/:orderId` | `cash.settle`. Undoes the settlement and deletes its automatic split incomes while the cash is open. 204, 409 `NO_OPEN_CASH_SESSION` / `CASH_SESSION_CLOSED`, 422 |
| `POST /api/cash-sessions/current/courier-change` | `cash.settle`. Body `{courierMemberId, amountCents}`: cash leaving the drawer with the courier; 201, 409 `NO_OPEN_CASH_SESSION`, 422 |
| `POST /api/cash-sessions/current/close` | `cash.close`. Body `{countedCashCents, countedTransferCents, note?}`; `0` is valid in both. Writes `closed_at`, the two differences and the per-method `cash_session_totals` snapshot in one D1 batch. 200 `{detail, pending}`, 409 `NO_OPEN_CASH_SESSION`. Without `cash.expected` the close is blind: both expected amounts arrive in this response |
| `GET /api/cash-sessions` | `cash.history`. Query `page` (1+) and `limit` (1-50, 20 by default). 200 `{sessions, page, limit, total}` of closed sessions, newest first; each row has the cash and transfer differences |
| `GET /api/cash-sessions/:id` | `cash.history`. 200 `CashSessionDetail` from the close snapshot (`totals`, `movements`, `courierIncomes`, `courierPayments`, `tipsCents`, `onTheStreet`), 404 `CASH_SESSION_NOT_FOUND` |
| `GET /api/couriers` | `orders.assign`. 200 `{memberId, firstName, lastName}[]` of the active couriers of the local, by name, each with `inProgressOrders` (orders currently `sent`) |
| `GET /api/couriers/summary` | `couriers.view`. Query `from`, `to` (local days, both inclusive; today by default), `status` (`delivered` by default, `sent` or `all`: delivered orders count by `delivered_at`, orders on the way by `sent_at`) and optional `courierMemberId`. 200 `{from, to, couriers: [{memberId, firstName, lastName, active}], rows: [{memberId, firstName, lastName, active, delivered, inProgress, shippingCents, tipCents}], totals}`; `couriers` lists every courier of the local (active or not) for the page's filter, so its options survive a range with no deliveries; a `memberId: null` row is "Sin repartidor", `active: false` marks a deactivated courier, and filtering by a courier with no deliveries returns his zero row. 422 for an unknown or foreign `courierMemberId` or another `status` |
| `GET /api/deliveries` | `requireCourier`. The courier's own `sent` orders, oldest first, with the data needed to deliver them (`customerName`, `customerPhone`, `deliveryAddress`, `deliveryLocation`, `notes`, `paymentMethod`, `splitCashCents`, `cashTenderedCents`, `paymentBreakdown`, `totalCents`, `shippingCents`, `tipCents`, `sentAt`). A stranger's order is never listed |
| `GET /api/deliveries/summary` | `requireCourier`. Query `from`, `to` (today by default). 200 `{from, to, delivered, shippingCents, tipCents}` of the courier's own delivered orders |
| `POST /api/deliveries/:id/delivered` | `requireCourier`. Marks one of the courier's own `sent` orders as `delivered` (stamping `delivered_at` and, for cash or split, paying it). Sends the "Entregado" WhatsApp notice like a board status change (change 17b). 200 order, 404 for an unknown or foreign order, 409 `INVALID_TRANSITION` if it is not `sent` |
| `PUT /api/restaurants/me/cover` | multipart/form-data, field `file` (WebP, max 1 MB); 200 `{coverUrl}`, 413 `FILE_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE`, 404 `RESTAURANT_NOT_FOUND`. No plan check |
| `DELETE /api/restaurants/me/cover` | 204 (also when there is no cover) |
| `PUT /api/restaurants/me/plan` | body `{plan: "basic" \| "pro", keepRestaurantIds?}`; updates `owner_accounts.plan` (shared across every locale of the account). A downgrade that leaves more active locales than the new cap needs `keepRestaurantIds` (exactly the cap, ids of the account) and pauses the rest in the same batch; without it 409 `LOCALES_OVER_LIMIT` with `{locales, maxLocales}`. An upgrade resumes paused locales, oldest first, up to the new cap. 200 restaurant (the current plan is a no-op), 403 `PLAN_SWITCH_DISABLED` unless `ALLOW_PLAN_SWITCH=true`, 404 `RESTAURANT_NOT_FOUND`, 422 `VALIDATION_ERROR`. Free test switch, see "Plan switch" |
| `GET /api/media/*` | Public, no session. Serves `logos/...`, `products/...` and `covers/...` keys only. 200 `image/webp` with `Cache-Control: public, max-age=31536000, immutable` and `X-Content-Type-Options: nosniff`; 404 `NOT_FOUND` |
| `GET /api/public/menus/:slug` | Public, no session. 200 `{restaurant: {name, slug, logoUrl, delivery, takeaway, coverUrl, description, colors: {background, primary}}, featured: {name, products} | null, categories: [{name, products: [{id, name, description, priceCents, imageUrl, available, ingredients}]}]}`; a paused locale (plan downgrade) answers `{paused: true, name, logoUrl}` with `Cache-Control: no-store` and no menu, and its `POST .../orders` answers 409 `LOCAL_PAUSED`; categories without products are left out. `featured` is the one featured category (`null` if there is none or it has no products) and it is never repeated in `categories`. `colors` are the saved ones only on a plan with `customColors` (Pro), the Menucito defaults otherwise, even if colors were saved before a downgrade. The only ids are the opaque product ids (the cart key); no owner, plan, status, WhatsApp or timestamps. `ingredients` (`{name, includedQty, minQty, maxQty, extraPriceCents}`) is empty unless the restaurant's plan has customizable ingredients, even if some were saved before a downgrade. Works for any plan and status. `Cache-Control: public, max-age=60` (the web pages `/<slug>` and `/<slug>/pedido` fetch it with `cache: "no-store"` and answer `Cache-Control: private, no-cache`, so pausing or resuming orders shows on the next load). 404 `RESTAURANT_NOT_FOUND` for an unknown, malformed or reserved slug |
| `GET /api/categories` | 200 `{categories: [{id, name, position, featured, products: [Product]}], usage: {products, maxProducts, productPhotos}}` (both lists ordered by `position`) |
| `POST /api/categories` | body `{name}` (trimmed, 1-40); 201 category, 409 `CATEGORY_NAME_TAKEN` (case-insensitive), 422 |
| `PATCH /api/categories/:id` | body `{name}`; 200 category, 404 `CATEGORY_NOT_FOUND`, 409 `CATEGORY_NAME_TAKEN`, 422 |
| `DELETE /api/categories/:id` | 204, 404, 409 `CATEGORY_NOT_EMPTY` (a category with products is never deleted) |
| `PUT /api/categories/order` | body `{ids}` with every category id exactly once; 204, 422 otherwise |
| `PUT /api/categories/:id/featured` | body `{featured: boolean}`; 204, 404 `CATEGORY_NOT_FOUND`, 422. `true` makes it the restaurant's only featured category (the previous one is unmarked in the same D1 batch, a partial unique index backs it); `false` unmarks it only if it was the featured one. No plan check |
| `PUT /api/categories/:id/products/order` | body `{ids}` with every product id of the category exactly once; 204, 404, 422 |
| `POST /api/products` | body `{categoryId, name, description?, priceCents, available?}`; 201 product, 403 `PLAN_LIMIT`, 404 `CATEGORY_NOT_FOUND`, 422 |
| `GET /api/products/:id` | 200 product, 404 `PRODUCT_NOT_FOUND` |
| `PATCH /api/products/:id` | any subset of the create fields; a new `categoryId` moves it to the end of that category; 200, 404, 422 |
| `DELETE /api/products/:id` | 204 (also deletes its photo), 404 |
| `PUT /api/products/:id/ingredients` | body `{ingredients: [{name, includedQty, minQty, maxQty, extraPriceCents}]}` (the whole ordered list; it replaces the saved one in one batch, `[]` clears it); 200 `{ingredients}`, 403 `PLAN_FEATURE` (plan without `customIngredients`), 404 `PRODUCT_NOT_FOUND`, 422 `VALIDATION_ERROR` |
| `PUT /api/products/:id/photo` | multipart/form-data, field `file` (WebP, max 1 MB); 200 `{imageUrl}`, 403 `PLAN_LIMIT`, 404, 413 `FILE_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE` |
| `DELETE /api/products/:id/photo` | 204 (also when there is no photo), 404 |
| `POST /api/products/:id/copy-to` | `menu.edit`. Body `{restaurantId, onConflict: "update" \| "duplicate"}`. Copies one product (photo cloned to a distinct R2 key, ingredients included, missing category created by normalized name) into another accessible locale of the account. 200 `{restaurantId, restaurantName, action, productName, categoryCreated}`, 403 `PLAN_LIMIT`, 404 `PRODUCT_NOT_FOUND` / `RESTAURANT_NOT_FOUND`, 409 `LOCAL_PAUSED`, 422 |
| `GET /api/menu/transfer-targets?productId=` | `menu.view`. Lists the other accessible locales of the account with `status` (`ok`, `exists`, `missingCategory`, `paused`), plus `categories` summary when `productId` is omitted or `missingCategoryName` / `duplicateName` when `productId` is given. 200 `{targets}`, 404 `PRODUCT_NOT_FOUND` |
| `POST /api/menu/import` | `menu.edit`. Body `{fromRestaurantId, categoryIds, onConflict: "skip" \| "update"}`. One-shot imports selected categories into the active locale (`update` overwrites price, description, photo, ingredients and featured without touching `available` or order). 200 `{categoriesCreated, productsCreated, productsUpdated, productsSkipped}`, 403 `PLAN_LIMIT`, 404, 409 `LOCAL_PAUSED`, 422 |
| `POST /api/menu/export` | `menu.edit`. Body `{toRestaurantIds, categoryIds, onConflict: "skip" \| "update"}`. Exports selected categories from the active locale to one or more accessible locales (one D1 batch per destination, validated up front). 200 `{results: [{restaurantId, name, categoriesCreated, productsCreated, productsUpdated, productsSkipped}]}`, 403 `PLAN_LIMIT`, 404, 409 `LOCAL_PAUSED`, 422 |
| `GET /api/members` | Owner only (account-scoped). Query `page`, `limit` (default 20), `courier=true`, `active=true`, `restaurantId` (members with access to that locale). 200 `{members: Member[], page, limit, total}`: first name, last name, email, phone (E.164), role, `isCourier`, `isOwner`, `allLocales`, `restaurantIds`, `active`; the owner first, then by name |
| `POST /api/members` | Owner only (account-scoped). Body `{firstName, lastName, email, password (8-128), roleId, phone?, isCourier?, allLocales?, restaurantIds?}` (at least one locale when `allLocales` is `false`). Creates the account with a verified email and a credential password; no email is sent. 201 member (never the password), 404 `RESTAURANT_NOT_FOUND` (any locale id outside the account), 409 `EMAIL_IN_USE`, 422 `VALIDATION_ERROR` |
| `PATCH /api/members/:id` | Owner only (account-scoped). Body with any of `{firstName, lastName, phone, roleId, isCourier, allLocales, restaurantIds}`; an `email` or `password` key is rejected. 200 member, 404 `MEMBER_NOT_FOUND` / `RESTAURANT_NOT_FOUND`, 409 `OWNER_IMMUTABLE` (changing the owner's role or locales), 422 |
| `PATCH /api/members/:id/active` | Owner only (account-scoped). Body `{active}`. Deactivating deletes the member's sessions. 200 member, 404, 409 `OWNER_IMMUTABLE` |
| `PUT /api/members/:id/password` | Owner only (account-scoped). Body `{password}`. Replaces the credential and deletes every session of that user. 204, 404, 409 `OWNER_IMMUTABLE`, 422 |
| `DELETE /api/members/:id` | Owner only (account-scoped). Deletes the member and the account (sessions and credentials with it); the email can be reused. 204, 404, 409 `OWNER_IMMUTABLE`, 409 `MEMBER_HAS_HISTORY` (the member has orders assigned in any locale: deactivate it instead) |
| `GET /api/roles` | Owner only (account-scoped). 200 `{roles: Role[]}` with `{id, name, isSystem, active, memberCount, permissions}`; the system role first (its `permissions` is `[]`: the owner check grants everything), then by name |
| `POST /api/roles` | Owner only (account-scoped). Body `{name (1-40), permissions}`; unknown keys are dropped, a permission without its parent key (a block without its tab, a tab without `stats.view`) is rejected. 201 role, 409 `ROLE_NAME_TAKEN` (case-insensitive, per account), 422 |
| `PATCH /api/roles/:id` | Owner only (account-scoped). Body with any of `{name, permissions, active}`; the permissions are replaced as a whole in one D1 batch and take effect across all locales on the member's next request. 200 role, 404 `ROLE_NOT_FOUND`, 409 `SYSTEM_ROLE` / `ROLE_NAME_TAKEN`, 422 |
| `DELETE /api/roles/:id` | Owner only (account-scoped). 204, 404, 409 `SYSTEM_ROLE`, 409 `ROLE_IN_USE` with `error.memberCount` |
| `GET /api/customers` | `customers.view`. Query `q` (name, or phone with 6+ digits in any format), `from`, `to` (`YYYY-MM-DD`, customers with a non-cancelled order in the range), `product`, `tag`, `sort` (`orders` default, `spent`, `last`, `name`, `since`), `dir`, `page` (25 per page). 200 `{items, total, page}`; numbers cover the whole history (orders = not cancelled, spent = delivered and paid) |
| `GET /api/customers/export.csv` | `customers.export`. Same filters, no page. CSV with Nombre, WhatsApp, Dirección, Pedidos, Gasto total, Ticket promedio, Primer pedido, Último pedido, Etiquetas, Notas, Acepta avisos |
| `GET /api/customers/heatmap` | `customers.view`. Same filters. 200 `{points: [{lat, lng, weight}], withoutAddress, total}`: one point per customer (latest address), weight = orders, max 5,000 |
| `GET /api/customers/:id` | `customers.view`. Data, the five indicators, tags, addresses and WhatsApp permission; 404 `CUSTOMER_NOT_FOUND` |
| `GET /api/customers/:id/orders?page=` | `customers.view`. Order history, 10 per page, newest first |
| `PATCH /api/customers/:id` | `customers.edit`. Body with any of `{name, phone, notes, whatsappOptOut, tagIds}`. 200 detail, 409 `PHONE_IN_USE` with `error.name` of the other customer |
| `DELETE /api/customers/:id` | `customers.delete`. Deletes the customer, addresses and tag links in one batch; its orders stay as "Cliente eliminado" (no phone, address or notes), so reports keep their totals. 204 |
| `DELETE /api/customers/:id/addresses/:addressId` | `customers.edit`. 204, 404 `CUSTOMER_ADDRESS_NOT_FOUND` |
| `POST /api/customers/import` | `customers.edit`. Body `{rows}` (max 50 already parsed rows; the admin sends batches). New phone creates a customer without WhatsApp permission; an existing one only fills empty notes and address and adds tags. Addresses go through Geocoding v3 (text only when not found or without key). 200 `{created, updated, errors: [{row, message}]}` |
| `GET /api/customer-tags` | `customers.view`. The local's tags |
| `POST /api/customer-tags`, `PATCH`/`DELETE /api/customer-tags/:id` | `customers.edit`. Body `{name (1-24), color}` (8-color palette). 409 `CUSTOMER_TAG_NAME_TAKEN` (case-insensitive), 404 `CUSTOMER_TAG_NOT_FOUND`; deleting removes it from every customer |
| `GET /api/coupons` | `coupons.view` (Pro, `PLAN_FEATURE` otherwise). Query `q` (code or linked customer), `status` (`active`, `scheduled`, `exhausted`, `expired`, `inactive`), `restaurantId`, `page`. Account-scoped, filtered to locales the member can access |
| `GET /api/coupons/options` | `coupons.edit`. Locales accessible to the member with their categories and products, plus `canSelectAllLocales` and `canViewCustomers` |
| `GET /api/coupons/customers?q=&restaurantIds=` | `coupons.edit` + `customers.view`. Searches customers grouped by locale for linking to a coupon |
| `POST /api/coupons` | `coupons.edit`. Creates a percent or fixed coupon (`scope`: `all`/`items`, `audience`: `everyone`/`linked`). 201 detail, 409 `COUPON_CODE_IN_USE` |
| `GET /api/coupons/:id` | `coupons.view`. Coupon detail, usage totals (account-wide uses, accessible-locales discount and sales), targets, and linked customers (names only with `customers.view`). 404 `COUPON_NOT_FOUND` |
| `GET /api/coupons/:id/orders?page=` | `coupons.view`. Orders that used the coupon in accessible locales (cancelled ones included as returned uses) |
| `PATCH /api/coupons/:id` | `coupons.edit` (needs access to all covered locales). 200 detail, 409 `COUPON_CODE_IN_USE` / `COUPON_LOCKED` (core fields locked after first order) |
| `DELETE /api/coupons/:id` | `coupons.edit` (needs access to all covered locales). 204, 409 `COUPON_IN_USE` if any order ever used it |
| `GET /api/coupons/message` | `coupons.view` (Pro). Returns `{message, defaultMessage}` for the active locale's WhatsApp coupon offer template |
| `PUT /api/coupons/message` | `coupons.edit` (Pro). Updates `restaurant_settings.coupon_message` (max 1000 chars, requires `{codigo}` and `{link}`, rejects unknown variables; `null`/empty resets to default) |
| `POST /api/coupons/special` | `coupons.edit` + `coupons.offer` + `customers.view` (Pro). Body `{customerIds (1-50), kind, value, endsAt?}`. Creates one personal 1-use coupon per customer in a single `db.batch`. 201 `{recipients, remainingGlobalUses}` |
| `POST /api/coupons/:id/links` | `coupons.offer` + `customers.view` (Pro). Body `{customerIds (1-50)}`. Links customers to an active/scheduled coupon valid in the active locale, guaranteeing >= 1 available use via `extra_uses` (idempotent). 200 `{recipients, remainingGlobalUses}`, 409 `COUPON_NOT_OFFERABLE`, 404 `CUSTOMER_NOT_FOUND` |
| `POST /api/coupons/:id/links/opened` | `coupons.offer` + `customers.view` (Pro). Body `{customerId}`. Stamps `whatsapp_opened_at` on the link. 200 `{whatsappOpenedAt}`, 409 `CUSTOMER_OPTED_OUT` |
| `POST /api/orders/coupon` | `orders.create`. Validates a coupon for a manual order without writing. 200 `{valid, code, summary, scope, discountCents, eligibleCents, needsPhone, lines}`, 409 `COUPON_REJECTED` (`reason`: `not_found`, `expired`, `exhausted`, `customer_limit`, `not_linked`, `no_items`, `below_minimum`) |
| `POST /api/public/menus/:slug/coupon` | Public (10/min per IP, 429 `RATE_LIMITED`). Validates a coupon for the public cart without writing; same 200 and 409 `COUPON_REJECTED` contract |
| `GET /api/reports/meta` | `stats.view`. 200 `{shifts, couriers, delivery, takeaway}`: the distinct opening slots with their label (for the Turno filter), the members marked as couriers plus those with deliveries in the last year, and whether the local delivers and/or has take away. 403 `PLAN_FEATURE` on a plan without `reports` |
| `GET /api/reports/evolution` | `stats.tab.evolution`. Query `from`, `to` (`YYYY-MM-DD`, Argentina time; today by default and at most 366 days), `shift`, `fulfillment`, `payment`, `source`, `courier` (empty = all). 200 `{range, previousRange, widgets}` for the Evolución tab (16a); 400 `INVALID_REPORT_RANGE`, 403 `FORBIDDEN` without the tab, 403 `PLAN_FEATURE` without `reports` |
| `GET /api/reports/billing` | `stats.tab.billing`. Same query and errors. 200 `{range, widgets}` for the Facturación tab (16b): total by payment method, orders by modality, Delivery and Take away by payment method (with a total row) and orders by source. A split order adds its part to each method; a disabled modality without sales is omitted |
| `GET /api/reports/sales` | `stats.tab.sales`. Same query and errors. 200 `{range, widgets}` for the Ventas tab (16b): Top 10 by units and by revenue, categories with their share, every product sold and the addons paid above what is included. Without `stats.amounts` there are no `*Cents` and no `byRevenue` |
| `GET /api/reports/couriers` | `stats.tab.couriers`. Same query and errors; `fulfillment` is ignored (the tab is always Delivery). 200 `{range, previousRange, widgets}` for the Repartidores tab (16c): orders, shipping, tips and average delivery time against the previous period, by courier (with the settled cash) and by zone (or a single "Tarifa fija" row). Only delivery sales with an assigned courier count |
| `GET /api/reports/cash` | `stats.tab.cash`. Same query and errors; only `shift` and `payment` apply (the method filters the method table and the movements, not the indicators). 200 `{range, widgets}` for the Arqueos tab (16c): the open drawer now (whatever the dates), 6 indicators, by shift, by method, the hand-made movements grouped by concept and the session detail. Sessions enter by `opened_at`; without `cash.expected` the expected, the counted, the difference and the cash on hand are removed |
| `GET /api/integrations/whatsapp` | `integrations.view`. 200 `{metaAvailable, qrAvailable, qrSession: {status, phone, statusDetail, autoSend, connectedAt} \| null, connection: {status, displayPhone, displayName, businessVerified, coexistence, autoSend, statusDetail, connectedAt} \| null, stats: {sent, free, failed}, localWhatsapp}` of the local; `stats` covers the last 30 days and `localWhatsapp` is the number customers order to. 503 `WHATSAPP_UNAVAILABLE` when neither Meta nor the QR is configured |
| `POST /api/integrations/whatsapp/connect` | `integrations.edit`. Body `{code, wabaId, phoneNumberId?, coexistence?}` from Embedded Signup (coexistence may report only the WABA; the API then reads its first number). Exchanges the code for the local's token, subscribes the app to its WABA (with `WHATSAPP_WEBHOOK_URL` as `override_callback_uri` when set, so each environment gets its own locals' webhooks from one Meta app), reads the phone and name, registers the number on the Cloud API when it is new (not coexistence and not registered yet; the two-step PIN is derived from `WHATSAPP_TOKEN_KEY` and the phone number id), and stores the connection with the token encrypted (AES-GCM). An Argentine number also becomes the local's WhatsApp in the same batch (notices only reach customers from the number they wrote to). 201 `{connection}`, 409 `WHATSAPP_PHONE_IN_USE`, 502 `WHATSAPP_ERROR` (nothing is stored; the message says what to do when Meta refuses the registration), 503 `WHATSAPP_UNAVAILABLE` |
| `POST /api/integrations/whatsapp/use-as-local` | `integrations.edit`. "Usar WhatsApp Business": the connected number becomes the local's WhatsApp. 200 like the GET; 502 `WHATSAPP_ERROR` when nothing is connected or the number is not Argentine |
| `PATCH /api/integrations/whatsapp` | `integrations.edit`. Body `{autoSend}`; 200 like the GET. 502 `WHATSAPP_ERROR` when the local has no connection |
| `DELETE /api/integrations/whatsapp` | `integrations.edit`. Unsubscribes the app (best effort), clears the token and leaves `status = "disconnected"`; the notices stay. 200 like the GET |
| `POST /api/integrations/whatsapp/qr` | `integrations.edit`. Body `{phone?}`: asks for a QR, or for a pairing code when there is a phone; also reconnects a session that stopped. 200 `{session, link: {state, qr, code, expiresAt, error}}` (`no-store`), 503 `WHATSAPP_QR_UNAVAILABLE` / `WHATSAPP_QR_FULL`, 502 `WHATSAPP_QR_SERVER_ERROR` |
| `GET /api/integrations/whatsapp/qr` | `integrations.edit`. Live QR or code while the dialog is open; same body as the POST |
| `PATCH /api/integrations/whatsapp/qr` | `integrations.edit`. Body `{autoSend}`; 200 like `GET /api/integrations/whatsapp` |
| `DELETE /api/integrations/whatsapp/qr` | `integrations.edit`. Removes the linked device from the phone and forgets the session; 200 like `GET /api/integrations/whatsapp` |
| `POST /api/webhooks/whatsapp-qr` | Called by `apps/whatsapp`, signed with `WHATSAPP_QR_SECRET` (401 otherwise): connected, disconnected, restricted, inbound and message status. 200 `{accepted, reason?, recorded?}`; with `accepted: false` the service unlinks the device |
| `GET /api/webhooks/whatsapp` | Public. Meta's verification: `hub.mode=subscribe`, `hub.verify_token` (must match `WHATSAPP_WEBHOOK_VERIFY_TOKEN`) and `hub.challenge`; 200 with the challenge, 403 otherwise |
| `POST /api/webhooks/whatsapp` | Public. `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with `META_APP_SECRET`) is mandatory: 401 otherwise. Answers 200 at once and processes with `waitUntil`: inbound messages open the customer's 24-hour window (the content is never stored) and statuses advance the notice by `wa_message_id` without going backwards. Idempotent (Meta retries for up to 7 days) |

Product: `{id, categoryId, name, description, priceCents, imageUrl, available, ingredients, position, createdAt, updatedAt}`. Prices are integer ARS cents (`900000` = `$9.000`); `available: false` means "Agotado". `ingredients` is the ordered list of customizable ingredients (`[]` when none), returned on every plan by `GET /api/categories` and `GET /api/products/:id`.

Ingredient: `{name, includedQty, minQty, maxQty, extraPriceCents}`. `extraPriceCents` is charged for each unit above `includedQty`. Rules (shared Zod schema, enforced by the API and the admin form): name 1-40 characters and unique inside the product ignoring case, quantities are integers 0-99, `maxQty >= 1`, `minQty <= includedQty <= maxQty`, extra price is zero or more, at most 20 per product. Ingredients are deleted with their product. This change only covers saving them in the admin; ordering them from the public menu and the price calculation come with the public menu.

All `/api/restaurants/*`, `/api/categories/*`, `/api/products/*`, `/api/orders/*`, `/api/cash-sessions/*`, `/api/couriers/*`, `/api/deliveries/*`, `/api/members/*`, `/api/roles/*`, `/api/reports/*`, `/api/customers/*`, `/api/customer-tags/*`, `/api/coupons/*` and `/api/integrations/*` endpoints answer 401 `UNAUTHORIZED` without a session, 403 `NO_LOCALES` when a member has no locales assigned, and 404 `RESTAURANT_NOT_FOUND` when the user has no account or `X-Restaurant-Id` points to an inaccessible locale. `/api/webhooks/*` is public (Meta calls it). Besides the codes listed per endpoint, any of them can answer the access errors of "Users and roles" below (the `/api/deliveries/*` ones answer 403 `NOT_A_COURIER` when the member is not marked as a courier). The active locale comes from `X-Restaurant-Id` (defaulting to the member's first accessible locale by creation date); an id that belongs to another locale or account answers 404, never 403. WhatsApp numbers are stored normalized as `549` + area code + number (digits only).

### Users and roles

An owner account (`owner_accounts`) holds the plan and groups all its locales (`restaurants`), roles (`roles`) and people (`restaurant_members`, one account per user via `UNIQUE(user_id)`). Each member accesses either all current and future locales (`all_locales = 1`, always true for the owner) or the locales listed in `member_restaurants`. The middleware `requireMember` (`apps/api/src/middleware/require-member.ts`) reads `X-Restaurant-Id`, validates locale access, and puts `accountId`, `restaurantId` and effective permissions on `c.var.member` on every request, so role or locale changes take effect on the next request without signing in again. Each route of the owner's API declares one guard (`requirePermission(key)`, `requireOwner`, `allowAnyMember` or `requireCourier`; the last one needs `is_courier` and opens `/api/deliveries/*` for the active locale); `test/route-guards.test.ts` fails when a registered route declares none.

Permissions are text keys `<section>.<action>`, defined in `packages/shared/src/permissions.ts` (adding one needs no migration; a stored key that left the catalog is ignored). Each section has a `.view` key and its sub-permissions only count with the section checked:

| Section | Keys |
| --- | --- |
| Resumen | `summary.view` |
| Pedidos | `orders.view`, `orders.status` (change status, cancel), `orders.payment` (mark paid or pending), `orders.export` (CSV), `orders.assign` (choose the courier), `orders.create` (load an order by hand), `orders.settings` (messages per status change) |
| Cajas | `cash.view`, `cash.open`, `cash.movements` (create, edit, void), `cash.close`, `cash.settle` (settle orders, give change), `cash.history` (history and printed arqueo), `cash.expected` (see the expected and the cash totals; without it the close is blind, and the Arqueos report hides the expected, the counted, the difference and the cash on hand) |
| Repartidores | `couriers.view` (daily summary by courier; the page is `/repartidores`) |
| Clientes | `customers.view`, `customers.edit` (edit, tags, import), `customers.delete`, `customers.export` (CSV). Existing roles do not get them |
| Mi menú | `menu.view`, `menu.edit` |
| Mi local | `store.view`, `store.edit` (data, appearance, hours, delivery, payments, pause; also the `/me/places/*` lookups) |
| Link y QR | `qr.view` (the QR card inside Resumen; no section of its own) |
| Integraciones | `integrations.view`, `integrations.edit` (connect, disconnect and the automatic-notice switch). Existing roles do not get them |
| Reportes | `stats.view`, plus three levels: general `stats.amounts` (see $ amounts) and `stats.export` (CSV); filters `stats.f.date`, `stats.f.shift`, `stats.f.fulfillment`, `stats.f.payment`, `stats.f.source`, `stats.f.courier`; tabs `stats.tab.evolution`, `stats.tab.billing`, `stats.tab.sales`, `stats.tab.couriers`, `stats.tab.cash`; and the blocks `stats.w.<tab>.<block>` (34 in the catalog). A block needs its tab and the tab needs `stats.view`; `effectivePermissions` drops a block whose chain is incomplete |

Reads need the `.view` key and writes the sub-permission; `GET /api/restaurants/me/settings`, `/hours`, `/location` and `/delivery-zones` need `store.view`. "Usuarios" (`/api/members`, `/api/roles`) and "Plan y pagos" (`PUT /api/restaurants/me/plan`) are owner only: they are not permissions anyone can be given. "Mis repartos" (`/api/deliveries/*`, admin `/mis-repartos`) is not a permission either: it follows the `is_courier` mark, so the same member keeps its role's sections and gains the courier one. Reports has a third level: the 47 keys below `stats.view` are declared in `packages/shared/src/report-permissions.ts`, migration `0017` gives them to every role that already had `stats.view`, and new roles start without them. The same tree feeds the roles editor and Usuarios › Reportes › "Configurar vista por rol" (`/reportes/configurar`), which previews a role's page and saves the draft through `PATCH /api/roles/:id`.

New error codes (body `{"error": {"code", "message", ...}}`):

| Code | Status | When |
| --- | --- | --- |
| `FORBIDDEN` | 403 | The member lacks the permission; the body carries `error.permission` with the missing key |
| `MEMBER_INACTIVE` | 403 | The owner deactivated the user |
| `OWNER_ONLY` | 403 | A member who is not the owner called an owner-only route |
| `MEMBER_NOT_FOUND`, `ROLE_NOT_FOUND` | 404 | Unknown id, or one of another restaurant |
| `EMAIL_IN_USE` | 409 | The email already has an account (any restaurant, any sign-up method) |
| `OWNER_IMMUTABLE` | 409 | Role, active flag, password or deletion of the owner's member |
| `SYSTEM_ROLE` | 409 | Editing, deactivating or deleting the "Dueño" role |
| `ROLE_IN_USE` | 409 | Deleting a role with members; the body carries `error.memberCount` |
| `ROLE_NAME_TAKEN` | 409 | Another role of the restaurant has that name (case-insensitive) |
| `COURIER_REQUIRED` | 409 | Moving a delivery order to `sent` without an assigned courier |
| `PHONE_IN_USE` | 409 | Editing a customer with the phone of another customer; the body carries `error.name` |
| `CUSTOMER_TAG_NAME_TAKEN` | 409 | Another tag of the local has that name (case-insensitive) |
| `PAYMENT_LOCKED` | 409 | Changing the payment method of a paid order (or one entered in a cash drawer) |
| `CASH_SESSION_ALREADY_OPEN` | 409 | Opening a cash when the restaurant already has one open |
| `NO_OPEN_CASH_SESSION` | 409 | Movements, settlements, change or close without an open cash ("Abrí la caja primero") |
| `CASH_SESSION_CLOSED` | 409 | Touching a movement, settlement or order of a cash that is already closed |
| `ORDER_SETTLED` | 409 | Returning an order to pending while it is entered in a cash; undo the settlement first |
| `MOVEMENT_LOCKED` | 409 | Editing or voiding an automatic split income, a change row or an already voided movement |
| `CASH_SESSION_NOT_FOUND`, `CASH_MOVEMENT_NOT_FOUND` | 404 | Unknown cash or movement id, or one of another restaurant |
| `NOT_A_COURIER` | 403 | A member without the `is_courier` mark called an `/api/deliveries/*` route |
| `MEMBER_HAS_HISTORY` | 409 | Deleting a member with orders assigned; deactivate it instead |
| `INVALID_REPORT_RANGE` | 400 | A reports range with `from` after `to` or longer than 366 days |
| `WHATSAPP_UNAVAILABLE` | 503 | The API has no Meta app/client/token key configured, or the webhook verify token is missing |
| `WHATSAPP_ERROR` | 502 | Meta failed while connecting the local (or the local has no connection for `PATCH`) |
| `WHATSAPP_PHONE_IN_USE` | 409 | Another local already connected that `phone_number_id`, or has that number linked by QR |
| `WHATSAPP_QR_UNAVAILABLE` | 503 | No `WHATSAPP_QR_SERVERS` / `WHATSAPP_QR_SECRET` in this environment |
| `WHATSAPP_QR_FULL` | 503 | Every QR server reached its capacity |
| `WHATSAPP_QR_SERVER_ERROR` | 502 | The QR server did not answer |
| `NOTIFICATION_NOT_FOUND` | 404 | Unknown notice id, or one of another order/local |

A user who is already a member also gets 409 `ALREADY_HAS_RESTAURANT` on `POST /api/restaurants`. Accounts created by the owner go through `apps/api/src/auth-admin.ts` (Better Auth's internal adapter): verified email, hashed password, no email sent. API error messages are in Spanish.

### Logo and media (R2)

- The restaurant logo is available on every plan (no plan check). The admin (`/local`, "Mi local") normalizes any PNG, JPG, WebP, GIF or SVG in the browser to a 512x512 WebP ("contain", transparent padding) and uploads only that WebP; SVGs are rasterized through an `<img>`, so their scripts never run and the SVG itself is never uploaded.
- The Worker validates size (<= 1 MB), `Content-Type: image/webp` and the `RIFF....WEBP` signature, writes `logos/<restaurantId>/<random>.webp` to the `MEDIA` bucket (`menucito-media`), stores the public path in `restaurant_appearance.logo_url`, then deletes the previous object (a failed delete is only logged).
- Local: `wrangler dev --local` emulates R2 with Miniflare (data in `apps/api/.wrangler`); no bucket or Cloudflare account is needed. Tests use the Workers-runtime R2 binding.
- Uploads go through the Worker on purpose (no presigned URLs): presigned R2 URLs need S3 API credentials and do not work with the local emulator. Product photos use the same path (an 800x800 WebP is ~50-150 KB).
- Cover (admin `/local`, "Mi local" > Apariencia): available on every plan. Normalized in the browser to a 1200x400 WebP ("cover", center-cropped; PNG, JPG, WebP or GIF, no SVG) and uploaded at once. Stored as `covers/<restaurantId>/<random>.webp` in `restaurant_appearance.cover_url`, same validation and replace order as the logo (`services/covers.ts`).
- Product photos (admin `/menu`): one photo per product, normalized in the browser to an 800x800 WebP ("cover": scaled to fill and center-cropped). Accepted sources: PNG, JPG, WebP, GIF (no SVG). The file input uses `accept="image/*"` without `capture`, so phones offer both camera and gallery. Stored as `products/<restaurantId>/<random>.webp`, same validation and replace order as the logo; deleting a product deletes its photo.

### Plan limits

Plan limits live only in `packages/shared/src/plans.ts` (`PLAN_LIMITS`, `planLimitsFor`); unknown plans get Basic. Basic: up to 40 products, product photos included. Pro: unlimited products. One photo per product on every plan; no category limit. Only creating products is limited (403 `PLAN_LIMIT`): a restaurant above the limit keeps, edits, moves and deletes its products.

Plan flags (`PlanLimits`): `maxLocales` (Basic 1, Pro 2; overridden per account via `owner_accounts.max_locales_override` and `maxLocalesFor`), `maxProducts` (Basic 40, Pro unlimited), `productPhotos` (both plans), `customIngredients` and `customColors` (both `false` on Basic, `true` on Pro), `cashRegister` (`true` on both plans; turning it off makes every `/api/cash-sessions/*` route answer 403 `PLAN_FEATURE`) and `reports` (`false` on Basic, `true` on Pro; every `/api/reports/*` route answers 403 `PLAN_FEATURE` without it), and `coupons` (`false` on Free/Basic, `true` on Pro; every `/api/coupons/*` route answers 403 `PLAN_FEATURE` without it, and downgrades never delete coupon data). `customColors` gates the menu's background and primary colors (see "Menu theme"); cover, description and the featured category have no plan limit. Customizable ingredients are a Pro feature: writing them without the flag answers 403 `PLAN_FEATURE` and changes nothing, while reading is open to every plan. A downgrade never deletes them: the admin shows the saved list read-only inside the locked "Ingredientes" section until the account is Pro again. The admin and the API read the flag from `planLimitsFor(plan)`, never from `plan === "pro"`. In the product editor, Basic accounts see "Ingredientes" and "Extras y variantes" greyed out with the PRO badge and a "Ver plan Pro" link (`ProLock`); "Extras y variantes" is a "Próximamente" placeholder on every plan (no data, no API).


### Order flow and lifecycle

1. **Ordering & Validation**: The diner builds their cart in `apps/web`. In `/<slug>/pedido`, the phone number is validated with Argentine format (`normalizeArWhatsapp`). If the store has paused orders (`acceptingOrders: false`), an informative status banner is shown and submission is disabled. If subtotal is below `minOrderCents`, an alert informs the user and disables submission.
2. **Idempotency & Submission**: On form submission, a client UUID `clientOrderId` is retrieved from or generated in `localStorage` (`getOrCreateToken`) and posted to `POST /api/public/menus/:slug/orders`.
3. **Server Integrity**: The API recalculates all line prices and options against D1. If prices or availability changed in the interim, it responds 409 (`PRICE_CHANGED` or `PRODUCT_UNAVAILABLE`).
4. **Customer Linking & Rate Limiting**: Customers are deduplicated by `restaurant_id + phone`. If a phone has 3 or more active orders (`new`, `preparing`, `ready`), it is throttled with 429 `ORDER_THROTTLED`. IP submissions are limited to 10 requests per minute.
5. **WhatsApp Handoff**: The order is stored with a sequential `#number` per restaurant. The API returns `{ order, whatsappUrl }`. The frontend clears the cart, removes the idempotency token, displays a confirmation screen with `#number`, and triggers handoff to WhatsApp with the pre-filled message.
6. **Owner Operations**: The owner manages orders in `/pedidos` (polling every 5s while visible): the "Activos" board has the columns Nuevos, En preparación, Listos, Enviados (delivery orders only) and Entregados (orders delivered today by `delivered_at`, up to 50), plus an "Individual" list by status for small screens. Board and Individual filter by fulfillment (`?modo=delivery|takeaway`, kept in the URL); the map shows only deliveries. A toast announces new orders on any admin screen. Advance status with optimistic concurrency control (`PATCH /api/orders/:id/status`), choose the courier on a ready delivery order (`POST /api/orders/:id/assign`, which passes it to Enviado), toggle payment (`PATCH /api/orders/:id/payment`), and export history as CSV (`GET /api/orders/export`). The gear opens "Ajustes de pedidos": the messages kept for each status change (delivery, with optional takeaway variants), saved to `order_message_templates`; change 17b uses them as the source of the WhatsApp notices. "Nuevo pedido" loads a counter or WhatsApp order with the public catalog, recalculated prices, payment (cash, transfer or split), tip and "Pago completo"; it starts in Nuevo and shows its source (Web, Local, WhatsApp) across the board, the Individual list and the detail. `/cajas` opens a cash with an initial amount, shows the totals by method, enters delivered cash orders ("Ingresar a la caja"), records movements, pays couriers, gives them change and closes with the counted cash; closed arqueos live in `/cajas/historial` and print from `/cajas/:id/imprimir`. A member marked as a courier also sees "Mis repartos" (`/mis-repartos`): their assigned orders on the way, a one-tap delivery and their day's numbers.

### WhatsApp notices (change 17b)

Each local connects **its own** WhatsApp Business number through Meta's Embedded Signup (`featureType: whatsapp_business_app_onboarding`, so coexistence with the phone app is kept). Menucito is a Meta Tech Provider and stores the local's token encrypted in D1 (`whatsapp_connections.access_token_enc`, AES-GCM with `WHATSAPP_TOKEN_KEY`); it never resells messages or uses Meta templates.

- After a successful status change (and after assigning a courier, which sends a Ready order), `services/whatsapp-notifier.ts` runs inside `waitUntil`. It sends by itself only with a `connected` connection, `auto_send` on and a customer who accepted notices; it records a `skipped` notice when the customer opted out. With Meta's 24-hour window open (`customers.wa_last_inbound_at`) it sends a free-form text: the message written in "Ajustes de pedidos" or the default one (`DEFAULT_ORDER_MESSAGES`), and the admin shows an "Enviando mensaje…" → "Enviado" toast; in any other case (also without a connection) it stores `pending_manual` for a person to send, and it never sends a template. The unique `(order_id, target_status)` key makes it idempotent.
- **"Avisar"** (spec 29a): when the notice of the current status did not go out, the board and the Individual view offer it in the three-dots menu of the order, and the detail as a button. It is a `https://wa.me/<phone>?text=<body>` link that opens only when tapped; afterwards it says "WhatsApp abierto 21:35" (`opened_at`) and can be tapped again. It never says "Enviado", because nobody knows. When the order moves on, the older notice is no longer offered.
- A failed send also shows "⚠ Aviso no enviado", with the Spanish reason and "Reintentar" in the detail. There are no automatic retries.
- **Bell** (spec 29a): "WhatsApp se desconectó" and "No se pudo enviar el aviso del pedido #45", with the unread count of each user. They are resolved by reconnecting, sending, tapping "Avisar" or moving the order. A deliberate disconnect creates none. The admin polls every 60 s while the tab is visible, and the daily cron deletes rows older than 30 days.
- `POST /api/webhooks/whatsapp` validates `X-Hub-Signature-256`, records only **when** the customer wrote (never the content) and advances notice statuses with `wa_message_id` (`sent` → `delivered` → `read`, or `failed`), never backwards.
- `GET /api/orders` adds `whatsappOptIn`, `whatsappWindowOpen` and `pendingNotice`; `GET /api/orders/whatsapp-config` gives the orders screen the connection, the switch and the messages without needing `orders.settings`.
- Without `META_APP_ID`, `META_APP_SECRET` and `WHATSAPP_TOKEN_KEY` the API answers 503 `WHATSAPP_UNAVAILABLE` and Integraciones shows "WhatsApp no está disponible". Going to production needs the Meta business verification, the app review and the Tech Provider step (owner's monotributo); meanwhile the Meta test number is enough.

### WhatsApp by QR (change 29a)

The alternative to Meta: the local links its phone as in WhatsApp Web. It is not an official connection and WhatsApp may restrict the number. A local uses one provider at a time, and the old one is dropped only once the new one works. By QR a notice goes out by itself to every customer who accepted notices, even if they never wrote: the 24-hour rule is only Meta's.

- `apps/whatsapp` (Node 22.18+, port 8790, listens on 127.0.0.1) keeps one connection per local and its files in `apps/whatsapp/data/`. Those files give access to the WhatsApp accounts: never copy or commit them. D1 only stores the status (`whatsapp_sessions`).
- At most 20 messages per minute per local, each waits up to 10 minutes, and a message whose result is unknown is never sent again: the order shows "Avisar".
- Local setup ($0): copy `apps/whatsapp/.env.example` to `.env`, put the same `WHATSAPP_QR_SECRET` there and in `apps/api/.dev.vars`, set `WHATSAPP_QR_SERVERS=[{"id":"local","url":"http://localhost:8790","capacity":10}]` and run `pnpm --filter @menucito/whatsapp dev`.
- Staging without a server ($0): `pnpm whatsapp:staging` runs the service on this computer behind a free Cloudflare quick tunnel and stores its address in the staging API. It works while the command is open.
- A real server: [`apps/whatsapp/deploy/README.md`](apps/whatsapp/deploy/README.md) and `pnpm deploy:whatsapp root@<ip>`.
- Without those two variables the QR card is hidden. In a deployed environment both are secrets, never in `wrangler.jsonc`, and the service needs a machine that is always on.

### Plan switch (testing aid)

Until Mercado Pago exists there is no way to pay, so `/plan` ("Plan y pagos") can switch the restaurant between Basic and Pro for free. This lets the plan limits and Pro behavior be tested end to end; it is not a product feature and the future checkout and webhook will replace it. It is guarded by two flags, both off by default:

- `ALLOW_PLAN_SWITCH=true` (API, `apps/api/.dev.vars`): the real guard. Without it `PUT /api/restaurants/me/plan` answers 403 `PLAN_SWITCH_DISABLED` and never changes a plan. It is deliberately absent from `wrangler.jsonc`, so no deployed environment has it unless someone adds it on purpose.
- `VITE_PLAN_SWITCH=true` (admin, build time): only shows or hides the switch button on `/plan`. Without it the page shows the plans and "El pago de planes estará disponible pronto."

Set both together locally; keep both unset in staging and production. Downgrading never deletes or hides products: a restaurant above the Basic limit keeps them all and only new products are blocked (403 `PLAN_LIMIT`).

After pulling schema changes, apply new migrations locally: `pnpm --filter @menucito/api db:migrate:local`.

### Admin panel routes and shell

Every admin page with a restaurant lives inside `AdminShell` (`apps/admin/src/components/shell`), a layout route under `RequireAuth` and `RequireRestaurant`: a 240px sidebar from 1024px, and a top bar with a drawer (native modal `<dialog>`) below it. Both render the same `NavPanel` (restaurant logo or initials, name, plan, sections and "Cerrar sesión"). Navigation items and route matching live in `apps/admin/src/lib/nav.ts`; the menu and the routes are filtered by the member's permissions (`RequirePermission`, with the "No tenés acceso" and deactivated-user screens), and actions the member cannot perform are hidden.

| Route | Section |
| --- | --- |
| `/` | Resumen (public link, WhatsApp, product and category counts) |
| `/pedidos` | Pedidos (tablero con columnas activas, historial con filtros de fecha/estado/pago, detalle, acciones, asignación de repartidor y exportación CSV) |
| `/cajas`, `/cajas/historial`, `/cajas/:id`, `/cajas/:id/imprimir` | Cajas (apertura, caja abierta, movimientos, ingresos de repartidores, pagos, cambio y cierre; historial de arqueos, detalle y reporte A4 imprimible) |
| `/clientes`, `/clientes/mapa` | Clientes: list with search, filters (fecha, compró, etiqueta), sort, pages of 25, CSV export and import; the sheet (indicators, history, notes, tags, addresses, edit, delete); heatmap with deck.gl over Google Maps using the same filters |
| `/repartidores` | Repartidores (resumen diario de entregados, envíos y propinas por repartidor, con filtro de repartidor y rango de fechas; acciones Pagar y Dar cambio) |
| `/mis-repartos` | Mis repartos (solo con `is_courier`): pedidos en camino ordenados por cercanía, "Ver ruta en Maps", llamar, marcar entregado y los números del día |
| `/menu`, `/menu/products/new`, `/menu/products/:id` | Mi menú |
| `/local` | Mi local |
| `/usuarios/lista`, `/usuarios/roles` | Usuarios (owner only): people with access, and roles with their permission tree |
| `/integraciones` | Integraciones: connect the local's own WhatsApp with Meta's Embedded Signup or by QR, the automatic-notice switch, the connection status and the notices of the last 30 days |
| `/plan` | Plan y pagos (current plan, the two plans, optional test switch) |
| `/reportes`, `/reportes/configurar` | Reportes (Pro): Evolución, Facturación (totals by payment method and modality, tables by modality and by source), Ventas (Top 10, categories, products with search and pages of 20, addons), Repartidores (indicators, by courier with settled cash, by zone) and Arqueos (open drawer now, indicators, by shift, by method, movements and sessions). The owner configures what each role sees and previews the five tabs. Campañas is gray |

Login, sign-up, forgot/reset password, verify email and onboarding render outside the shell. `document.title` is "<Sección> · Menucito".

### Admin environment

| Variable | Purpose |
| --- | --- |
| `VITE_PUBLIC_BASE` | Host shown in the public menu link (`<host>/<slug>`), which opens the menu in a new tab. Default `menucito.com` (placeholder); locally `localhost:4321` |
| `VITE_PLAN_SWITCH` | `true` shows the free plan switch on `/plan` (UI only; the API flag `ALLOW_PLAN_SWITCH` is the real guard). Default off |
| `VITE_META_APP_ID` | Meta app id; loads the Facebook SDK on Integraciones. Empty means "WhatsApp no está disponible" |
| `VITE_META_ES_CONFIG_ID` | Embedded Signup configuration id (`featureType: whatsapp_business_app_onboarding`) |

### Public web app (`apps/web`)

| Route | Behavior |
| --- | --- |
| `/` | Prerendered placeholder landing ("FUTURA LANDING"); works without the API and without client JavaScript |
| `/<slug>/pedido` | Order detail: cart lines with steppers, breakdown (Productos, Envío, Propina, Total), store pause banner, minimum order check, and form (name, phone, fulfillment, address, payment method with transfer bank details). On a delivery order paid by transfer it offers the tip: 4%, 8%, 10%, 14% or another whole-pesos amount up to $50.000 (none selected by default, and the tip is added to the total without being kept in the cart). Submitting persists the order to the database via `POST /api/public/menus/:slug/orders`, clears the cart, shows confirmation card, and redirects to WhatsApp with the formatted order message |
| `/<slug>` | Server-rendered menu. Reads `GET /api/public/menus/:slug` from the server (no CORS involved). 200 with `Cache-Control: public, max-age=60`; 404 "No encontramos este menú" for an unknown, invalid or reserved slug (the API is not called for the last two); 503 when the API is down or answers 5xx (`no-store`); a paused locale shows its logo, name and "Este local no está disponible por ahora" (200, `no-store`); 301 to the lowercase URL for an uppercase slug |

The menu header shows the cover (or a soft tone of the primary color), the overlapping logo, the name and the description (no Delivery/Retiro selector, which only exists in `/<slug>/pedido`, and no opening-hours label yet). The featured category comes first as a horizontal row; the category nav is sticky and highlights the section in view (with JavaScript off the chips still work as anchors). `<meta name="description">` is the restaurant description, or "Menú de <name>" without one.

#### Menu theme

Only two colors are stored (background and primary, Pro); the rest of the palette (ink, surface, muted, text on primary, accent, danger, ...) is derived by `themeFromColors` in `@menucito/shared` (`packages/shared/src/theme.ts`) with contrast guarantees, and saving is rejected (422) when the primary color has less than 3:1 contrast against the background. The same function is rendered in two ways:

- Web: `Layout.astro` puts `themeCssVars(themeFromColors(colors))` as the `style` of `<body>` on `/<slug>` and `/<slug>/pedido` (the landing and error pages keep the default theme); `global.css` only uses the `--color-*` tokens.
- Admin: the live preview in "Mi local" (`MenuPreview`) applies the same CSS variables, scoped to the phone frame, from the unsaved draft and without network requests.

The cart lives only in the browser: `localStorage` key `menucito:cart:<slug>` (one per restaurant, versioned, tolerant of missing or corrupt data) and the order form is remembered under `menucito:order-form:<slug>`. Nothing is stored or sent to the server. A stored cart is reconciled against the current menu on every page (sold out or removed products are dropped, ingredient ranges and prices use the current values) and the diner is told once. Prices come only from the shared functions in `packages/shared/src/cart.ts`. Not wired yet: the WhatsApp message, `order_events`, delivery fees, minimum order and per-restaurant payment methods (the list is fixed: Efectivo, Transferencia).

Until the "Publicar cambios" flow and the KV copy exist, the menu is read live from the database through the API, so an edit in the admin shows up on a reload (within the 60 seconds of the browser cache). Reserved slugs include the root-domain pages (`precios`, `planes`, `terminos`, `privacidad`, `contacto`).

| Variable | Purpose |
| --- | --- |
| `PUBLIC_API_URL` | API base URL used by the web server to fetch menus and to build absolute logo and photo URLs. Default `http://127.0.0.1:8787`. Read at build and dev time (set it in `apps/web/.env`, gitignored) |

## Environment variables (`apps/api/.dev.vars`)

| Variable | Purpose |
| --- | --- |
| `BETTER_AUTH_SECRET` | Signing/encryption secret (`openssl rand -base64 32`) |
| `BETTER_AUTH_URL` | Public origin of the app. Local: `http://localhost:5173` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth credentials (guide below) |
| `RESEND_API_KEY` | Resend API key. Empty = log emails to the console |
| `EMAIL_FROM` | Sender address. Local/no domain: `onboarding@resend.dev` |
| `ALLOW_PLAN_SWITCH` | `true` enables the free plan switch endpoint. Local testing only; never set it in a deployed environment |
| `WEB_ORIGINS` | Comma-separated allowed origins for public order creation and CORS preflight. Default `http://localhost:4321,http://127.0.0.1:4321` |

After editing `.dev.vars`, restart the API dev server.

## Get Google OAuth credentials

1. Go to https://console.cloud.google.com and sign in.
2. Top bar project picker -> **New project** -> name it `menucito` -> **Create**. Select it.
3. Left menu -> **APIs & Services** -> **OAuth consent screen** (may appear as **Google Auth Platform**). Click **Get started**.
   - App name: `Menucito`. User support email: your email. Next.
   - Audience: **External**. Next.
   - Contact information: your email. Next. Accept the policy and **Create**.
4. In the consent screen/Audience section, while the app is in "Testing" status, add your Google account under **Test users** (**Audience** -> **Test users** -> **Add users**). Only test users can sign in until you publish the app.
5. Left menu -> **Clients** (or **APIs & Services** -> **Credentials**) -> **Create client** (**Create credentials** -> **OAuth client ID**).
   - Application type: **Web application**. Name: `Menucito local`.
   - **Authorized JavaScript origins** -> Add URI: `http://localhost:5173`
   - **Authorized redirect URIs** -> Add URI: `http://localhost:5173/api/auth/callback/google`
   - **Create**.
6. Copy the **Client ID** and **Client secret** into `apps/api/.dev.vars`:
   ```
   GOOGLE_CLIENT_ID=...apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=...
   ```
7. Restart the API and click "Continuar con Google" on http://localhost:5173/login.

For production add the production origin and redirect URI (`https://<your-domain>/api/auth/callback/google`) to the same client.

## Get a Resend API key

1. Create an account at https://resend.com (the free plan is enough).
2. Dashboard -> **API Keys** -> **Create API Key**. Name: `menucito-local`. Permission: **Sending access**. **Add**.
3. Copy the key (starts with `re_`; it is shown only once) into `apps/api/.dev.vars`:
   ```
   RESEND_API_KEY=re_...
   EMAIL_FROM=onboarding@resend.dev
   ```
4. Restart the API.

Limitation: without a verified domain, Resend only lets you send from `onboarding@resend.dev` and only to the email address of your own Resend account. To email other recipients, add and verify a domain in **Domains** and use an address on it as `EMAIL_FROM`.

## Google Maps (cuotas y alertas)

Checklist manual en Google Cloud Console antes de pasar a producción:

- **Key del servidor (`GOOGLE_MAPS_SERVER_KEY`)**: restringida a Places API (New) y Geocoding API (y por IP si aplica), con cuota diaria con techo (por ejemplo, 2.000 solicitudes/día en cada una).
- **Key del navegador (`PUBLIC_GOOGLE_MAPS_KEY` / `VITE_GOOGLE_MAPS_KEY`)**: restringida a Maps JavaScript API y por HTTP referrer (dominios de la web y del admin), con cuota diaria con techo (por ejemplo, 1.000 cargas/día).
- **Alerta de presupuesto en Billing**: USD 10 por mes, con avisos al 50%, 90% y 100%.

## Notes

- Sign up with an already registered email returns an explicit "email already in use" error (product requirement). Better Auth normally hides this when email verification is required (anti-enumeration), so this is a deliberate trade-off implemented in a `before` hook in `apps/api/src/auth.ts`.
- Production (later): `app.` and `api.` subdomains will need cross-subdomain cookies, and Resend needs a verified domain. D1 `database_id` in `apps/api/wrangler.jsonc` is a placeholder for local use.
