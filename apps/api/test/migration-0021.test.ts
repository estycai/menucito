import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

// Own file so `MIGRATION_DB` starts empty and can be stopped just before 0021.
const NOW = 1_700_000_000_000;
const db = env.MIGRATION_DB;
const migration = env.TEST_MIGRATIONS.find((entry) => entry.name.startsWith("0021"));

const columnsOf = async (table: string) =>
  (await db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all<{ name: string }>()).results.map((row) => row.name);

beforeAll(async () => {
  expect(migration).toBeDefined();
  await applyD1Migrations(db, env.TEST_MIGRATIONS.filter((entry) => entry.name < "0021"));

  await db.batch([
    db
      .prepare("INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('u1', 'Marta Gómez', 'marta@example.com', 1, ?, ?)")
      .bind(NOW, NOW),
    db
      .prepare("INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('u2', 'Luis Paz', 'luis@example.com', 1, ?, ?)")
      .bind(NOW, NOW),
    db
      .prepare("INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('u3', 'Ana Staff', 'ana@example.com', 1, ?, ?)")
      .bind(NOW, NOW),
    db
      .prepare(
        "INSERT INTO restaurants (id, owner_id, slug, name, whatsapp, delivery, takeaway, plan, status, created_at, updated_at) VALUES ('r1', 'u1', 'uno', 'Uno', '5491112345678', 1, 1, 'basic', 'trial', ?, ?)",
      )
      .bind(NOW, NOW),
    db
      .prepare(
        "INSERT INTO restaurants (id, owner_id, slug, name, whatsapp, delivery, takeaway, plan, status, created_at, updated_at) VALUES ('r2', 'u2', 'dos', 'Dos', '5491187654321', 1, 0, 'pro', 'active', ?, ?)",
      )
      .bind(NOW + 10, NOW + 10),
    db
      .prepare("INSERT INTO restaurant_appearance (restaurant_id, description, updated_at) VALUES ('r1', 'Local 1', ?)")
      .bind(NOW),
    db
      .prepare("INSERT INTO restaurant_appearance (restaurant_id, description, updated_at) VALUES ('r2', 'Local 2', ?)")
      .bind(NOW + 10),
    db
      .prepare("INSERT INTO roles (id, restaurant_id, name, is_system, active, created_at, updated_at) VALUES ('role-o1', 'r1', 'Dueño', 1, 1, ?, ?)")
      .bind(NOW, NOW),
    db
      .prepare("INSERT INTO roles (id, restaurant_id, name, is_system, active, created_at, updated_at) VALUES ('role-c1', 'r1', 'Cajero', 0, 1, ?, ?)")
      .bind(NOW, NOW),
    db
      .prepare("INSERT INTO roles (id, restaurant_id, name, is_system, active, created_at, updated_at) VALUES ('role-o2', 'r2', 'Dueño', 1, 1, ?, ?)")
      .bind(NOW + 10, NOW + 10),
    db.prepare("INSERT INTO role_permissions (role_id, permission) VALUES ('role-c1', 'orders.view')"),
    db
      .prepare(
        "INSERT INTO restaurant_members (id, restaurant_id, user_id, role_id, first_name, last_name, is_owner, is_courier, active, created_at, updated_at) VALUES ('m-o1', 'r1', 'u1', 'role-o1', 'Marta', 'Gómez', 1, 0, 1, ?, ?)",
      )
      .bind(NOW, NOW),
    db
      .prepare(
        "INSERT INTO restaurant_members (id, restaurant_id, user_id, role_id, first_name, last_name, is_owner, is_courier, active, created_at, updated_at) VALUES ('m-s1', 'r1', 'u3', 'role-c1', 'Ana', 'Staff', 0, 1, 1, ?, ?)",
      )
      .bind(NOW, NOW),
    db
      .prepare(
        "INSERT INTO restaurant_members (id, restaurant_id, user_id, role_id, first_name, last_name, is_owner, is_courier, active, created_at, updated_at) VALUES ('m-o2', 'r2', 'u2', 'role-o2', 'Luis', 'Paz', 1, 0, 1, ?, ?)",
      )
      .bind(NOW + 10, NOW + 10),
    db
      .prepare(
        `INSERT INTO orders (id, restaurant_id, number, client_token, status, fulfillment, payment_method, customer_name, customer_phone, subtotal_cents, shipping_cents, total_cents, courier_member_id, settled_by_member_id, created_at, updated_at)
         VALUES ('o1', 'r1', 1, 'tok-1', 'delivered', 'delivery', 'cash', 'Pepe', '5491111111111', 500000, 0, 500000, 'm-s1', 'm-o1', ?, ?)`,
      )
      .bind(NOW, NOW),
    db
      .prepare(
        "INSERT INTO cash_sessions (id, restaurant_id, opened_at, opening_cash_cents, opened_by_member_id, opened_by_name) VALUES ('cs1', 'r1', ?, 100000, 'm-o1', 'Marta Gómez')",
      )
      .bind(NOW),
  ]);

  await applyD1Migrations(db, env.TEST_MIGRATIONS);
});

describe("migration 0021_owner_accounts", () => {
  it("moves plan, status and owner to owner_accounts and adds account_id to restaurants", async () => {
    const restCols = await columnsOf("restaurants");
    expect(restCols).toContain("account_id");
    expect(restCols).not.toContain("plan");
    expect(restCols).not.toContain("status");

    // `owner_id` no longer has a UNIQUE index so an owner can hold multiple locales.
    const restIndexes = (
      await db.prepare("SELECT name FROM pragma_index_list('restaurants')").all<{ name: string }>()
    ).results.map((r) => r.name);
    expect(restIndexes).not.toContain("restaurants_owner_id_unique");
    expect(restIndexes).toContain("restaurants_account_id_idx");

    const accounts = (
      await db.prepare("SELECT owner_user_id, plan, max_locales_override FROM owner_accounts ORDER BY owner_user_id").all()
    ).results;
    expect(accounts).toEqual([
      // Migration 0026 (spec 25) later renames the old free plan `basic` to `free`.
      // 0027 (21c) later drops the unused `status` column.
      { owner_user_id: "u1", plan: "free", max_locales_override: null },
      { owner_user_id: "u2", plan: "pro", max_locales_override: null },
    ]);
  });

  it("moves roles and members to account_id while preserving their ids and setting all_locales for owners", async () => {
    const rolesCols = await columnsOf("roles");
    expect(rolesCols).toContain("account_id");
    expect(rolesCols).not.toContain("restaurant_id");

    const memberCols = await columnsOf("restaurant_members");
    expect(memberCols).toContain("account_id");
    expect(memberCols).toContain("all_locales");
    expect(memberCols).not.toContain("restaurant_id");

    const members = (
      await db
        .prepare(
          `SELECT m.id, a.owner_user_id, m.is_owner, m.all_locales, r.account_id = m.account_id AS same_account
             FROM restaurant_members m
             JOIN owner_accounts a ON a.id = m.account_id
             JOIN roles r ON r.id = m.role_id
            ORDER BY m.id`,
        )
        .all()
    ).results;
    expect(members).toEqual([
      { id: "m-o1", owner_user_id: "u1", is_owner: 1, all_locales: 1, same_account: 1 },
      { id: "m-o2", owner_user_id: "u2", is_owner: 1, all_locales: 1, same_account: 1 },
      { id: "m-s1", owner_user_id: "u1", is_owner: 0, all_locales: 0, same_account: 1 },
    ]);
  });

  it("backfills member_restaurants and keeps every referencing table intact with valid foreign keys", async () => {
    const links = (await db.prepare("SELECT member_id, restaurant_id FROM member_restaurants ORDER BY member_id").all()).results;
    expect(links).toEqual([
      { member_id: "m-o1", restaurant_id: "r1" },
      { member_id: "m-o2", restaurant_id: "r2" },
      { member_id: "m-s1", restaurant_id: "r1" },
    ]);

    expect(await db.prepare("SELECT courier_member_id, settled_by_member_id FROM orders WHERE id = 'o1'").first()).toEqual({
      courier_member_id: "m-s1",
      settled_by_member_id: "m-o1",
    });
    expect(await db.prepare("SELECT opened_by_member_id FROM cash_sessions WHERE id = 'cs1'").first()).toEqual({
      opened_by_member_id: "m-o1",
    });
    expect(await db.prepare("SELECT permission FROM role_permissions WHERE role_id = 'role-c1'").first()).toEqual({
      permission: "orders.view",
    });
    expect(await db.prepare("SELECT description FROM restaurant_appearance WHERE restaurant_id = 'r1'").first()).toEqual({
      description: "Local 1",
    });

    const fkErrors = (await db.prepare("PRAGMA foreign_key_check").all()).results;
    expect(fkErrors).toEqual([]);
  });
});
