import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

describe("@workspace/db lazy initialization", () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;

  afterEach(() => {
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
  });

  it("imports @workspace/db without throwing when DATABASE_URL is unset, and throws only on DB access", async () => {
    delete process.env.DATABASE_URL;

    const dbMod = await import("@workspace/db");
    assert.ok(dbMod.scansTable);
    assert.ok(dbMod.userTokensTable);
    assert.equal(typeof dbMod.getPool, "function");
    assert.equal(typeof dbMod.getDb, "function");
    assert.equal(typeof dbMod.runMigrations, "function");
    assert.ok(dbMod.resolveMigrationsFolder().endsWith("drizzle"));

    assert.throws(() => dbMod.getPool(), /DATABASE_URL must be set/);
    assert.throws(() => dbMod.getDb(), /DATABASE_URL must be set/);
    assert.throws(() => dbMod.db.select(), /DATABASE_URL must be set/);
  });
});
