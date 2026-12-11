import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

// Own file so `MIGRATION_DB` starts empty and can be stopped just before 0022.
const NOW = 1_700_000_000_000;
const db = env.MIGRATION_DB;

beforeAll(async () => {
  expect(env.TEST_MIGRATIONS.some((entry) => entry.name.startsWith("0022"))).toBe(true);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.filter((entry) => entry.name < "0022"));

  await db.batch([
    db
      .prepare("INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('u1', 'Marta Gómez', 'marta@example.com', 1, ?, ?)")
      .bind(NOW, NOW),
    db
      .prepare("INSERT INTO owner_accounts (id, owner_user_id, plan, status, created_at, updated_at) VALUES ('a1', 'u1', 'pro', 'active', ?, ?)")
      .bind(NOW, NOW),
    db
      .prepare(
        "INSERT INTO restaurants (id, owner_id, account_id, slug, name, whatsapp, delivery, takeaway, created_at, updated_at) VALUES ('r1', 'u1', 'a1', 'uno', 'Uno', '5491112345678', 1, 1, ?, ?)",
      )
      .bind(NOW, NOW),
  ]);

  await applyD1Migrations(db, env.TEST_MIGRATIONS);
});

describe("migration 0022_restaurant_paused", () => {
  it("adds a nullable paused_at, so every existing locale stays active", async () => {
    const column = await db
      .prepare("SELECT type, \"notnull\" AS not_null FROM pragma_table_info('restaurants') WHERE name = 'paused_at'")
      .first<{ type: string; not_null: number }>();
    expect(column).toEqual({ type: "INTEGER", not_null: 0 });
    expect(await db.prepare("SELECT paused_at FROM restaurants WHERE id = 'r1'").first()).toEqual({ paused_at: null });
  });

  it("keeps the data and the foreign keys intact", async () => {
    expect(await db.prepare("SELECT name, slug FROM restaurants WHERE id = 'r1'").first()).toEqual({ name: "Uno", slug: "uno" });
    expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  });
});
