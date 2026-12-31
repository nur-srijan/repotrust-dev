import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

export type Database = NodePgDatabase<typeof schema>;

export interface DbPoolStats {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
}

let cachedPool: pg.Pool | null = null;
let cachedDb: Database | null = null;
let cachedUrl: string | undefined;

function getConnectionString(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL must be set. Did you forget to provision a database?",
    );
  }
  return url;
}

function readPoolMax(): number {
  const raw = process.env.DB_POOL_MAX;
  if (!raw) return 10;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
}

export function getPool(): pg.Pool {
  const url = getConnectionString();
  if (cachedPool && cachedUrl === url) return cachedPool;
  cachedUrl = url;
  cachedPool = new Pool({
    connectionString: url,
    max: readPoolMax(),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  cachedDb = null;
  return cachedPool;
}

export function getDb(): Database {
  const currentPool = getPool();
  if (cachedDb) return cachedDb;
  cachedDb = drizzle(currentPool, { schema });
  return cachedDb;
}

export function getPoolStats(): DbPoolStats {
  if (!cachedPool) {
    return { totalCount: 0, idleCount: 0, waitingCount: 0 };
  }
  return {
    totalCount: cachedPool.totalCount,
    idleCount: cachedPool.idleCount,
    waitingCount: cachedPool.waitingCount,
  };
}

export async function closeDb(): Promise<void> {
  if (!cachedPool) return;
  const toClose = cachedPool;
  cachedPool = null;
  cachedDb = null;
  cachedUrl = undefined;
  await toClose.end();
}

export const pool: pg.Pool = new Proxy({} as pg.Pool, {
  get(_target, prop) {
    const instance = getPool();
    const value = Reflect.get(instance, prop, instance);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});

export const db: Database = new Proxy({} as Database, {
  get(_target, prop) {
    const instance = getDb();
    const value = Reflect.get(instance, prop, instance);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});

export function resolveMigrationsFolder(): string {
  const fromEnv = process.env.DRIZZLE_MIGRATIONS_DIR;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(moduleDir, "../drizzle"),
    path.resolve(moduleDir, "../../lib/db/drizzle"),
    path.resolve(moduleDir, "../../../lib/db/drizzle"),
    path.resolve(process.cwd(), "lib/db/drizzle"),
    path.resolve(process.cwd(), "../../lib/db/drizzle"),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  return candidates[0];
}

export async function runMigrations(
  migrationsFolder = resolveMigrationsFolder(),
): Promise<void> {
  await migrate(getDb(), { migrationsFolder });
}

export * from "./schema";
