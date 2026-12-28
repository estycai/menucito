import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

// Own file so `MIGRATION_DB` starts empty and can be stopped just before 0031.
const NOW = 1_700_000_000_000;
const db = env.MIGRATION_DB;
const migration = env.TEST_MIGRATIONS.find((entry) => entry.name.startsWith("0031"));
let before: Record<string, unknown>[] = [];

const allOrders = async () =>
  (await db.prepare("SELECT * FROM orders ORDER BY number").all<Record<string, unknown>>()).results;

beforeAll(async () => {
  expect(migration).toBeDefined();
  await applyD1Migrations(db, env.TEST_MIGRATIONS.filter((entry) => entry.name < "0031"));
  await db.batch([
    db.prepare("INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('u1', 'Marta', 'marta@example.com', 1, ?1, ?1)").bind(NOW),
    db.prepare("INSERT INTO owner_accounts (id, owner_user_id, plan, created_at, updated_at) VALUES ('a1', 'u1', 'pro', ?1, ?1)").bind(NOW),
    db.prepare("INSERT INTO restaurants (id, owner_id, account_id, slug, name, whatsapp, delivery, takeaway, created_at, updated_at) VALUES ('r1', 'u1', 'a1', 'uno', 'Uno', '5491112345678', 1, 1, ?1, ?1)").bind(NOW),
    db.prepare("INSERT INTO customers (id, restaurant_id, name, phone, created_at, updated_at) VALUES ('c1', 'r1', 'Ana', '5491144441111', ?1, ?1)").bind(NOW),
    ...[1, 2].map((n) =>
      db
        .prepare(
          "INSERT INTO orders (id, restaurant_id, number, client_token, customer_id, customer_name, customer_phone, fulfillment, payment_method, subtotal_cents, shipping_cents, discount_cents, total_cents, created_at, updated_at) VALUES (?2, 'r1', ?3, ?2, 'c1', 'Ana', '5491144441111', 'takeaway', 'cash', 1000, 0, ?4, ?5, ?1, ?1)",
        )
        .bind(NOW, `o${n}`, n, n === 2 ? 100 : 0, n === 2 ? 900 : 1000),
    ),
  ]);
  before = await allOrders();
  await applyD1Migrations(db, [migration!]);
});

describe("migration 0031 (coupons)", () => {
  it("keeps every existing order as it was, without a coupon", async () => {
    expect(before).toHaveLength(2);
    expect(await allOrders()).toEqual(before.map((order) => ({ ...order, coupon_code: null })));
  });

  it("leaves the foreign keys consistent and enforced", async () => {
    expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
    await expect(db.prepare("UPDATE orders SET promo_code_id = 'missing' WHERE id = 'o1'").run()).rejects.toThrow();
  });

  it("makes the code unique per account ignoring case", async () => {
    const insert = (id: string, code: string) =>
      db
        .prepare("INSERT INTO promo_codes (id, account_id, code, kind, value, created_at, updated_at) VALUES (?2, 'a1', ?3, 'percent', 10, ?1, ?1)")
        .bind(NOW, id, code)
        .run();
    await insert("p1", "PROMO");
    await expect(insert("p2", "promo")).rejects.toThrow();
  });
});
