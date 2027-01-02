# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Menucito is a multi-tenant digital menu and ordering SaaS for restaurants (Argentina). `README.md` is the detailed reference (setup, full endpoint table, error codes, plan limits); this file covers what you need to be productive fast.

## Commands

pnpm 12 + Turborepo, Node 22+. Workspaces: `apps/api`, `apps/admin`, `apps/web`, `apps/whatsapp`, `packages/shared`.

```bash
pnpm install
pnpm turbo lint typecheck test build        # full check, run before finishing a change
pnpm --filter @menucito/api exec vitest run test/orders-owner.test.ts           # single file
pnpm --filter @menucito/api exec vitest run test/orders-owner.test.ts -t "name" # single test
```

First-time local setup:

```bash
cp apps/api/.dev.vars.example apps/api/.dev.vars
pnpm --filter @menucito/api db:migrate:local   # re-run after pulling new migrations
```

Run three terminals: `pnpm --filter @menucito/api dev` (:8787), `pnpm --filter @menucito/admin dev` (:5173), `pnpm --filter @menucito/web dev` (:4321). Local D1/R2 are Miniflare state in `apps/api/.wrangler`; no Cloudflare account needed. There is no seed script.

DB changes: edit `apps/api/src/db/schema.ts`, then `pnpm --filter @menucito/api db:generate` (migrations in `apps/api/migrations/`). Tests apply them via `test/apply-migrations.ts`.

## Architecture

- **`packages/shared`**: zod schemas and pure helpers (cart, orders, delivery quoting, hours, plans, permissions...). Consumed as source (`main: ./src/index.ts`, no build). The API validates with them, admin forms use them via react-hook-form, web uses them for cart and pricing. The API always recomputes order totals server-side (409 `PRICE_CHANGED`).
- **`apps/api`**: Hono on Cloudflare Workers, D1 (Drizzle, SQLite) and R2 (`MEDIA`). Strict layering: `routes/` (HTTP + zod) -> `services/` (business rules, domain errors in `services/errors.ts`) -> `repositories/` (Drizzle). Only services touch `storage/media.ts`. Services and repositories are factories (`createXService(repo, now, generateId)`) so tests can inject dependencies.
- **`apps/admin`**: React 19 + Vite + Tailwind 4 + TanStack Query + react-router. Talks to the API same-origin at `/api` (Vite proxy), Better Auth client in `lib/auth-client.ts`.
- **`apps/whatsapp`**: Node service (not a Worker) that keeps the numbers linked by QR open with Baileys (pinned; only `src/connection.ts` imports it). It runs the TypeScript directly, so imports carry `.ts` and `@menucito/shared` is type-only. `data/` holds the linked accounts: treat it as a password.
- **`apps/web`**: Astro SSR on Cloudflare + Preact islands. Fetches the public menu server-side from the API (`PUBLIC_API_URL`); the browser posts orders cross-origin to `POST /api/public/menus/:slug/orders`. Order flow ends in a WhatsApp hand-off (`whatsappUrl`); no online payments exist yet.

### Multi-tenancy
Every operational table is keyed by `restaurant_id`, while accounts (`owner_accounts`), roles (`roles`) and members (`restaurant_members` + `member_restaurants`) live at the owner-account level (`account_id`). The active locale comes from `X-Restaurant-Id` validated by `requireMember` (or the member's first accessible locale by creation date when omitted), never from the request body. Ids or headers from an inaccessible locale or another account answer 404, never 403; a member with no locales answers 403 `NO_LOCALES`.

### Permissions
- Catalog of keys (`<section>.<action>`, e.g. `orders.status`, `menu.edit`) lives in `packages/shared/src/permissions.ts`. Sub-permissions only count when the section `.view` is granted. Adding a key needs no migration.
- The Owner is the member with the system role "Dueño" (all keys). Users/roles and plan changes are owner-only, not assignable.
- **Every owner-API route must declare exactly one guard**: `requirePermission(key)`, `requireOwner`, `allowAnyMember` or `requireCourier` (a member marked `is_courier`, the only way into `/api/deliveries/*`). `apps/api/test/route-guards.test.ts` fails otherwise, and new routes must be added to the `OWNER_ROUTES` table in `apps/api/test/route-permissions.ts`.
- Admin gating mirrors this in `apps/admin/src/lib/access.ts`, `nav.ts` and `components/guards.tsx`, fed by `access` from `GET /api/restaurants/me`.

### Plans
Defined ONLY in `packages/shared/src/plans.ts`. Read flags through `planLimitsFor(plan)`, never `plan === "pro"`. Errors: 403 `PLAN_LIMIT` (product count), 403 `PLAN_FEATURE`. Downgrades never delete data; the public menu hides Pro data when the plan lacks it. A downgrade that leaves more active locales than the cap needs `keepRestaurantIds` (409 `LOCALES_OVER_LIMIT` otherwise); the rest get `restaurants.paused_at` and are read-only (every write 403 `LOCAL_PAUSED` via a middleware after `requireMember`, advancing order status and closing an open cash session excepted; public menu `{paused: true}`, public order and 20b transfers 409). Upgrading resumes them oldest first. `PUT /api/restaurants/me/plan` is a free switch gated by API `ALLOW_PLAN_SWITCH=true` (deliberately absent from `wrangler.jsonc`) and admin `VITE_PLAN_SWITCH=true`.

### Delivery and maps
`deliveryMode` is `flat` or `zones` (`quoteDelivery` in shared `delivery.ts`). Zones mode needs store lat/lng. The API server key calls Places API (New) autocomplete/details and Geocoding v3 only (`apps/api/src/google-maps.ts`); an empty key returns 503 `MAPS_UNAVAILABLE`. Browsers use `@googlemaps/js-api-loader` pinned to 2.1.3 in both frontends; keep them on the same version. It is prebundled in `apps/web/astro.config.mjs` (`optimizeDeps.include`) because the dynamic import 404s in dev otherwise.

### Media
Uploads go THROUGH the Worker (no presigned URLs). The browser normalizes to WebP (logo 512x512, cover 1200x400, product 800x800); the Worker validates <=1MB and the RIFF/WEBP signature. Served by public `GET /api/media/*`. The admin uploaders sit in `ImageDropzone` (drop or paste): a product photo takes a paste from anywhere on the page, logo and cover only while their box has the focus; inside a disabled fieldset (read-only members) it does nothing.

## Conventions and gotchas

- Error body is `{"error":{"code","message",...}}`. Prices are integer ARS cents. Timezone is `America/Argentina/Buenos_Aires`. WhatsApp numbers are stored normalized as `549` + area + number.
- Code, comments and docs are in English. User-facing strings and API messages are Spanish (rioplatense: "Tu link", "Mi local", "Agotado").
- Conventional commits, scoped, lowercase imperative (`feat(api):`, `fix(web):`, `refactor(admin):`, `docs:`). Changes are spec-first in `docs/changes/NN-*.md` (gitignored, local only).
- **Auth origin**: `BETTER_AUTH_URL` must be the admin origin (`http://localhost:5173`), not 8787. Cookies only work because Vite proxies `/api`; hitting :8787 from a browser breaks auth.
- **CORS**: the public order endpoint reads `WEB_ORIGINS` (comma-separated, e.g. `http://localhost:4321`) from `.dev.vars`. If it is missing, order submit from the local web is blocked.
- Empty `RESEND_API_KEY` logs `[email:dev] {...link}` in the API terminal instead of sending. Empty `GOOGLE_CLIENT_ID/SECRET` disables the Google provider.
- **D1 has no transactions**: multi-step writes use `db.batch` (role permission replace, featured category swap, ingredients replace, order creation, atomic coupon usage guards).
- Coupons (specs 28a & 28b, Pro plan): account-scoped in `promo_codes` (+ `promo_code_locales`, `promo_code_targets`, `promo_code_customers`); usage is counted from non-cancelled `orders` (no counter column). Public validation (`POST /api/public/menus/:slug/coupon`) is rate-limited to 10/min per IP. Order creation uses an atomic `json(CASE ...)` guard in `db.batch` to prevent concurrent over-redemption (409 `COUPON_REJECTED`). Edit order recalculates existing coupon discounts and requires `removeCoupon: true` (409 `COUPON_NO_LONGER_APPLIES`) if edited items no longer qualify. Offering coupons (28b) links existing coupons (guaranteeing >= 1 available use via `extra_uses`, 409 `COUPON_NOT_OFFERABLE`) or creates atomic 1-use personal special coupons, keeps those links when an "everyone" coupon is edited, tracks manual `wa.me` opens (`whatsapp_opened_at`, 409 `CUSTOMER_OPTED_OUT`), and stores per-locale templates in `restaurant_settings.coupon_message`; `GET /api/customers` accepts `inactiveDays` (1..3650, Argentina calendar days).
- WhatsApp notices (specs 17b & 29a): a status change creates one `order_notifications` row; it goes out by itself only when connected, with auto-send on, opt-in and (only through Meta) the 24 h window open. Anything else (even with no connection) is `pending_manual` and the admin shows "Avisar" (`NotifyButton`, a `wa.me` link opened only on tap, `opened_at`, never "Enviado"). The bell (`notifications`, `notification_reads`) is opened/resolved from the services only, one open row per type and order, and the daily cron deletes rows older than 30 days.
- WhatsApp by QR (spec 29a, part 2): `whatsapp_sessions` in D1 only has the status; the API and `apps/whatsapp` call each other with an HMAC (`WHATSAPP_QR_SECRET`, same rule in `qr-signature.ts` and `signature.ts`). One provider per local: Meta and QR drop each other only once the new one connects. By QR a notice stays `sending` until the service reports; after 12 min `unsentNoticeStatus` offers "Avisar". A message with an unknown result is never resent. The QR and code never go to D1 or logs.
- Order status moves forward only (steps may be skipped), takeaway cannot go `sent`, `sent` needs an assigned courier (409 `COURIER_REQUIRED`), `cancelled` is allowed from any active state. Concurrency uses `expectedStatus` (409 `CONCURRENT_MODIFICATION`). Rate limits: 3 active orders per phone, 10/min per IP. Delivering a cash order marks it paid (change 13); tips (`orders.tip_cents`) exist only on transfer delivery orders and are part of the total.
- Deactivating a member deletes its sessions; changing a password deletes all that user's sessions. An owner account can hold multiple locales (plan-capped via `maxLocalesFor(account)`); each user belongs to at most one account (`UNIQUE(user_id)`) and email is unique across accounts (409 `EMAIL_IN_USE`).
- Public menu: only one featured category per restaurant (partial unique index); the featured one is not repeated in `categories`; empty categories are omitted.
- `apps/api` script `auth:schema` points to `src/auth-cli.ts`, which does not exist. Better Auth tables are hand-managed in `src/db/schema.ts` via drizzle migrations.
- Astro `~7.3.8` and `@astrojs/cloudflare ~14.3.4` are pinned together for Node 22.12+; raise both at once.
- API tests run in the Workers runtime (`@cloudflare/vitest-plugin`) with in-memory D1/R2 and a 30s timeout (scrypt is slow). Admin/web/shared tests are colocated `*.test.ts` next to pure helpers; UI components are not unit-tested.
- The repo path contains spaces; quote it in shell commands.
