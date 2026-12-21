import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint, createAuthMiddleware, APIError } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "./db/schema";
import { sendEmail } from "./email";
import type { Env } from "./env";
import { supportSessionsServiceFor } from "./services/support-sessions";

export interface CreateAuthOptions {
  /** Workers `ctx.waitUntil`, so emails keep sending after the response is returned. */
  waitUntil?: (promise: Promise<unknown>) => void;
}

/**
 * Builds the Better Auth instance. Workers bindings are only available per request,
 * so this is a factory instead of a module-level singleton.
 */
export function createAuth(env: Env, options: CreateAuthOptions = {}) {
  const db = drizzle(env.DB, { schema });
  const hasGoogle = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  const local = isLocalAuthUrl(env.BETTER_AUTH_URL);

  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: authTrustedOrigins(env.BETTER_AUTH_URL),
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    // Deployed only: counters live in D1 because memory is per isolate. Login, sign-up and reset keep
    // Better Auth's stricter built-in rules on top of this default.
    rateLimit: { enabled: !local, storage: "database", window: 60, max: 100 },
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      ...(options.waitUntil ? { backgroundTasks: { handler: options.waitUntil } } : {}),
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        await sendEmail(env, {
          to: user.email,
          subject: "Restablecé tu contraseña",
          intro: `Hola ${user.name}, recibimos un pedido para restablecer tu contraseña.`,
          cta: "Restablecer contraseña",
          link: url,
        });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        await sendEmail(env, {
          to: user.email,
          subject: "Confirmá tu email",
          intro: `Hola ${user.name}, confirmá tu email para activar tu cuenta.`,
          cta: "Confirmar email",
          link: url,
        });
      },
    },
    socialProviders: hasGoogle
      ? {
          google: {
            clientId: env.GOOGLE_CLIENT_ID as string,
            clientSecret: env.GOOGLE_CLIENT_SECRET as string,
          },
        }
      : {},
    plugins: [supportEnterPlugin(env)],
    hooks: {
      // With requireEmailVerification Better Auth answers duplicate sign-ups with a generic
      // success (anti-enumeration). The product spec wants an explicit "email already in use"
      // error, so we check up front.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-up/email") return;
        const email = (ctx.body as { email?: unknown } | undefined)?.email;
        if (typeof email !== "string") return;
        const existing = await ctx.context.internalAdapter.findUserByEmail(email.toLowerCase());
        if (existing?.user) {
          throw APIError.from("UNPROCESSABLE_ENTITY", {
            code: "USER_ALREADY_EXISTS",
            message: "User already exists",
          });
        }
      }),
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * Better Auth plugin for the cross-domain support handoff (`GET /api/support/enter?token=...`, spec 27).
 * Uses Better Auth's own `internalAdapter.createSession` and `setSessionCookie` so cookies are signed
 * identically to normal sign-ins.
 */
function supportEnterPlugin(env: Env): BetterAuthPlugin {
  return {
    id: "support-enter",
    endpoints: {
      supportEnter: createAuthEndpoint("/support/enter", { method: "GET" }, async (ctx) => {
        const rawUrl = ctx.request?.url ?? `${env.BETTER_AUTH_URL}/api/auth/support/enter`;
        const token = new URL(rawUrl).searchParams.get("token") ?? "";
        const supportService = supportSessionsServiceFor(env.DB, env.BETTER_AUTH_URL);
        const resolved = await supportService.resolveValidGrant(token);
        if (!resolved) {
          throw ctx.redirect("/?supportError=expired");
        }

        const supportUser = await ctx.context.internalAdapter.findUserById(resolved.supportUserId);
        if (!supportUser) {
          throw ctx.redirect("/?supportError=expired");
        }

        const createdSession = await ctx.context.internalAdapter.createSession(
          resolved.supportUserId,
          false,
          { expiresAt: resolved.expiresAt },
        );

        const claimed = await supportService.claimGrant(resolved.grant.id, createdSession.id, resolved.expiresAt);
        if (!claimed) {
          await ctx.context.internalAdapter.deleteSession(createdSession.token).catch(() => undefined);
          throw ctx.redirect("/?supportError=expired");
        }

        await setSessionCookie(ctx, { session: createdSession, user: supportUser });
        throw ctx.redirect(`/?supportRestaurantId=${encodeURIComponent(resolved.grant.restaurantId)}`);
      }),
    },
  };
}

/** True when the admin runs on this machine (dev and tests). */
export function isLocalAuthUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

/** The admin origin, plus the Vite dev origin only when running locally. */
export function authTrustedOrigins(authUrl: string): string[] {
  return isLocalAuthUrl(authUrl) ? [authUrl, "http://localhost:5173"] : [authUrl];
}
