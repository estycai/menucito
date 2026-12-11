import { describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ApiError, RESTAURANT_KEY } from "./restaurant";
import { createQueryClient, isAccessError, isLocalPausedError, isRevokedLocaleError, isUnauthorizedError } from "./query-client";
import { ACTIVE_ORDERS_KEY, DELIVERED_TODAY_KEY, ORDERS_KEY } from "./orders";
import { SESSION_KEY, clearSession } from "./session";

describe("isUnauthorizedError", () => {
  it("is true only for an API 401", () => {
    expect(isUnauthorizedError(new ApiError(401, "UNAUTHORIZED", "x"))).toBe(true);
    expect(isUnauthorizedError(new ApiError(403, "FORBIDDEN", "x"))).toBe(false);
    expect(isUnauthorizedError(new Error("network"))).toBe(false);
  });
});

describe("createQueryClient", () => {
  const session = { user: { id: "u1" } };

  it("clears the session and the restaurant when a query answers 401", async () => {
    const client = createQueryClient();
    client.setQueryData(SESSION_KEY, session);
    client.setQueryData([...RESTAURANT_KEY, "u1"], { id: "r1" });

    await expect(
      client.fetchQuery({ queryKey: ["orders"], queryFn: () => Promise.reject(new ApiError(401, "UNAUTHORIZED", "x")) }),
    ).rejects.toThrow();

    expect(client.getQueryData(SESSION_KEY)).toBeNull();
    expect(client.getQueryData([...RESTAURANT_KEY, "u1"])).toBeUndefined();
  });

  it("clears the session when a mutation answers 401", async () => {
    const client = createQueryClient();
    client.setQueryData(SESSION_KEY, session);
    const mutation = client.getMutationCache().build(client, {
      mutationFn: () => Promise.reject(new ApiError(401, "UNAUTHORIZED", "x")),
    });

    await expect(mutation.execute(undefined)).rejects.toThrow();
    expect(client.getQueryData(SESSION_KEY)).toBeNull();
  });

  it("keeps the session on any other error", async () => {
    const client = createQueryClient();
    client.setQueryData(SESSION_KEY, session);

    await expect(
      client.fetchQuery({ queryKey: ["orders"], queryFn: () => Promise.reject(new ApiError(500, "INTERNAL", "x")) }),
    ).rejects.toThrow();

    expect(client.getQueryData(SESSION_KEY)).toEqual(session);
  });
});

describe("access errors", () => {
  it("isAccessError is true for permission and locale 403s only", () => {
    expect(isAccessError(new ApiError(403, "FORBIDDEN", "x"))).toBe(true);
    expect(isAccessError(new ApiError(403, "MEMBER_INACTIVE", "x"))).toBe(true);
    expect(isAccessError(new ApiError(403, "NO_LOCALES", "x"))).toBe(true);
    expect(isAccessError(new ApiError(403, "PLAN_FEATURE", "x"))).toBe(false);
    expect(isAccessError(new ApiError(403, "PLAN_LIMIT", "x"))).toBe(false);
    expect(isAccessError(new ApiError(401, "FORBIDDEN", "x"))).toBe(false);
  });

  it("isRevokedLocaleError is true only for 404 RESTAURANT_NOT_FOUND", () => {
    expect(isRevokedLocaleError(new ApiError(404, "RESTAURANT_NOT_FOUND", "x"))).toBe(true);
    expect(isRevokedLocaleError(new ApiError(404, "ORDER_NOT_FOUND", "x"))).toBe(false);
    expect(isRevokedLocaleError(new ApiError(403, "RESTAURANT_NOT_FOUND", "x"))).toBe(false);
  });

  it("refreshes the restaurant query when a query answers a permission 403, and keeps the session", async () => {
    const client = createQueryClient();
    client.setQueryData(SESSION_KEY, { user: { id: "u1" } });
    client.setQueryData([...RESTAURANT_KEY, "u1"], { id: "r1" });

    await expect(
      client.fetchQuery({ queryKey: ["orders"], queryFn: () => Promise.reject(new ApiError(403, "FORBIDDEN", "x")) }),
    ).rejects.toThrow();

    expect(client.getQueryState([...RESTAURANT_KEY, "u1"])?.isInvalidated).toBe(true);
    expect(client.getQueryData(SESSION_KEY)).toEqual({ user: { id: "u1" } });
  });

  it("does not re-invalidate the restaurant query when it answers 403 NO_LOCALES itself (no refetch loop)", async () => {
    const client = createQueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await expect(
      client.fetchQuery({
        queryKey: [...RESTAURANT_KEY, "u1"],
        queryFn: () => Promise.reject(new ApiError(403, "NO_LOCALES", "x")),
      }),
    ).rejects.toThrow();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("refreshes the restaurant query when a mutation answers a permission 403", async () => {
    const client = createQueryClient();
    client.setQueryData([...RESTAURANT_KEY, "u1"], { id: "r1" });
    const mutation = client.getMutationCache().build(client, {
      mutationFn: () => Promise.reject(new ApiError(403, "FORBIDDEN", "x")),
    });
    await expect(mutation.execute(undefined)).rejects.toThrow();
    expect(client.getQueryState([...RESTAURANT_KEY, "u1"])?.isInvalidated).toBe(true);
  });

  it("says why and refreshes the restaurant when a write hits a paused locale (spec 20c)", async () => {
    const spy = vi.spyOn(toast, "error").mockImplementation(() => "local-paused");
    const client = createQueryClient();
    client.setQueryData([...RESTAURANT_KEY, "u1"], { id: "r1" });
    const mutation = client.getMutationCache().build(client, {
      mutationFn: () => Promise.reject(new ApiError(403, "LOCAL_PAUSED", "Este local está pausado.")),
    });
    await expect(mutation.execute(undefined)).rejects.toThrow();
    expect(isLocalPausedError(new ApiError(403, "LOCAL_PAUSED", "x"))).toBe(true);
    expect(isAccessError(new ApiError(403, "LOCAL_PAUSED", "x"))).toBe(false);
    expect(spy).toHaveBeenCalledWith("Este local está pausado.", { id: "local-paused" });
    expect(client.getQueryState([...RESTAURANT_KEY, "u1"])?.isInvalidated).toBe(true);
    spy.mockRestore();
  });
});

describe("clearSession", () => {
  it("drops every order list so the next account never sees them (spec 11b)", () => {
    const client = createQueryClient();
    const page = { orders: [{ id: "o1" }], nextBefore: null };
    client.setQueryData(ACTIVE_ORDERS_KEY, page);
    client.setQueryData(DELIVERED_TODAY_KEY, page);
    client.setQueryData([...ORDERS_KEY, "history", {}], { pages: [page], pageParams: [undefined] });

    clearSession(client);

    expect(client.getQueryCache().findAll({ queryKey: ORDERS_KEY })).toHaveLength(0);
    expect(client.getQueryData(SESSION_KEY)).toBeNull();
  });
});
