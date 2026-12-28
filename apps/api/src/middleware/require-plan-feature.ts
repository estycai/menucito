import { createMiddleware } from "hono/factory";
import { planLimitsFor, type ApiErrorBody, type PlanLimits } from "@menucito/shared";
import type { AppEnv } from "../env";
import { createRestaurantsRepository } from "../repositories/restaurants";

/** Plan features that switch a whole owner-API section on or off (spec 25). */
export type SectionFeature = keyof Pick<PlanLimits, "couriers" | "customers" | "coupons">;

const FEATURE_MESSAGES: Readonly<Record<SectionFeature, string>> = {
  couriers: "Los repartidores están disponibles desde el plan Común",
  customers: "Clientes y WhatsApp están disponibles desde el plan Común",
  coupons: "Los cupones están disponibles en el plan Pro",
};

/**
 * 403 `PLAN_FEATURE` when the account's plan does not include `feature`. Runs after `requireMember`; it is not a
 * route guard (each route still declares exactly one), only a plan gate that adds one account lookup.
 */
export function requirePlanFeature(feature: SectionFeature) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const account = await createRestaurantsRepository(c.env.DB).findAccountById(c.get("member").accountId);
    if (!planLimitsFor(account?.plan ?? "")[feature]) {
      return c.json<ApiErrorBody>({ error: { code: "PLAN_FEATURE", message: FEATURE_MESSAGES[feature] } }, 403);
    }
    await next();
  });
}
