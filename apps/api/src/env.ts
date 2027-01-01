import type { PermissionKey } from "@menucito/shared";

export interface Env {
  DB: D1Database;
  /** R2 bucket `menucito-media` (logos). Emulated by Miniflare under `wrangler dev --local`. */
  MEDIA: R2Bucket;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  /**
   * `"true"` enables `PUT /api/restaurants/me/plan` (free plan switch, a testing aid until payments exist).
   * Never set in `wrangler.jsonc`: it is off in every deployed environment unless added on purpose.
   */
  ALLOW_PLAN_SWITCH?: string;
  /**
   * Server key for Places API (New) and Geocoding v3. Without it the address search answers 503
   * `MAPS_UNAVAILABLE`. Keep it restricted to those APIs (never the browser key).
   */
  GOOGLE_MAPS_SERVER_KEY?: string;
  /** Comma-separated list of allowed origins for public CORS. */
  WEB_ORIGINS?: string;
  /** Meta app with the WhatsApp use case (Tech Provider). Without it Integrations answers 503. */
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  /** Embedded Signup configuration id (`featureType: whatsapp_business_app_onboarding`). */
  META_ES_CONFIG_ID?: string;
  /** Token of `GET /api/webhooks/whatsapp`; Meta sends it back when verifying the URL. */
  WHATSAPP_WEBHOOK_VERIFY_TOKEN?: string;
  /**
   * Public URL of this environment's `/api/webhooks/whatsapp`. When set, connecting a local subscribes
   * the app to its WABA with it as `override_callback_uri`, so staging and production share one Meta app
   * and each receives its own locals' webhooks. Unset (local dev): Meta uses the app-level URL.
   */
  WHATSAPP_WEBHOOK_URL?: string;
  /** 32-byte AES-GCM key in base64 that encrypts the locals' access tokens in D1. */
  WHATSAPP_TOKEN_KEY?: string;
  /**
   * WhatsApp by QR (spec 29a). Servers running `apps/whatsapp`, as JSON:
   * `[{"id":"local","url":"http://localhost:8790","capacity":10}]`. Without it the QR option is hidden.
   */
  WHATSAPP_QR_SERVERS?: string;
  /** Signs both directions between the API and those servers. At least 32 characters. */
  WHATSAPP_QR_SECRET?: string;
  /** Test seam: replaces the calls to those servers. Never set in a deployed environment. */
  WHATSAPP_QR_CLIENT?: import("./whatsapp/qr-client").WhatsappQrClient;
  /**
   * Mercado Pago access token of the app that charges the plans (21c). Locally: the APP_USR- token of the
   * app created inside the TEST seller. Without it billing answers 503 `BILLING_UNAVAILABLE`.
   */
  MP_ACCESS_TOKEN?: string;
  /** Secret of the Mercado Pago webhook (`x-signature`). Without it the webhook answers 503. */
  MP_WEBHOOK_SECRET?: string;
  /** Overrides where Mercado Pago sends the owner back (default `BETTER_AUTH_URL/plan`); MP may refuse localhost. */
  MP_BACK_URL?: string;
  /** Dev only: payer email sent to Mercado Pago instead of the owner's (the test buyer's email). */
  MP_TEST_PAYER_EMAIL?: string;
  /** Test seam: replaces the Mercado Pago client. Never set in a deployed environment. */
  MP_CLIENT?: import("./mercadopago").MercadoPagoClient;
  /** Test seam: replaces the Meta client. Never set in a deployed environment. */
  WHATSAPP_CLIENT?: import("./whatsapp/graph").WhatsappClient;
  /** Cloudflare Access team domain for superadmin JWT verification (e.g. `salecomanda.cloudflareaccess.com`). */
  ACCESS_TEAM_DOMAIN?: string;
  /** Cloudflare Access application audience tag (distinct for staging and production). */
  ACCESS_AUD?: string;
  /** Comma-separated allowlist of superadmin emails (case-insensitive). */
  SUPERADMIN_EMAILS?: string;
  /**
   * Local dev only (never set in wrangler.jsonc): bypasses Cloudflare Access JWT verification and
   * authenticates `/api/superadmin/*` as this email.
   */
  SUPERADMIN_DEV_EMAIL?: string;
  /** Test seam: injects JWKS keys for `requireSuperadmin` without network calls. */
  ACCESS_JWKS?: JsonWebKey[];
}

/** The signed-in member of an account, resolved by `requireMember` (the active tenant comes from here). */
export interface MemberContext {
  memberId: string;
  userId: string;
  accountId: string;
  restaurantId: string;
  /** `true` when the active locale was paused by a plan downgrade: its guarded routes only allow reads. */
  localePaused: boolean;
  isOwner: boolean;
  /** `true` when the member is marked as a courier (`is_courier`). */
  isCourier: boolean;
  /** `true` when this request runs under a Sale Comanda support session (spec 27). */
  isSupport: boolean;
  /** Support session metadata, present only when `isSupport` is `true`. */
  supportSession?: {
    id: string;
    actorEmail: string;
    expiresAt: Date;
    restaurantId: string;
  };
  /** `true` when the member automatically accesses every locale of the account (always true for the owner). */
  allLocales: boolean;
  /** `false` when the owner deactivated the user. */
  active: boolean;
  /** Effective keys: every key for the owner, none for an inactive role, otherwise the normalized stored ones. */
  permissions: readonly PermissionKey[];
  role: { id: string; name: string; active: boolean };
}

/** Hono environment shared by the app and its routers. */
export interface AppEnv {
  Bindings: Env;
  Variables: {
    /** Authenticated user id, set by `requireSession`. */
    userId: string;
    /** Better Auth session id, set by `requireSession`. */
    sessionId: string;
    /** Set by `requireMember`. */
    member: MemberContext;
    /** Set by `requireSuperadmin`. */
    superadmin: { email: string };
  };
}
