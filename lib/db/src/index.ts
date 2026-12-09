import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

// Keep the web server bootable for static/frontend-only deployments. Database-backed
// routes call requireDb() and return a clear configuration error until DATABASE_URL
// is provisioned in the environment.
export const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      // Bound connect/idle waits so a hung database fails requests instead
      // of hanging them. Pool size stays at the pg default until the
      // pooled-vs-unpooled DATABASE_URL shape is verified by the operator.
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
    })
  : null;
export const db = pool ? drizzle(pool, { schema }) : null;
export type AppDb = NonNullable<typeof db>;

export function requireDb(): AppDb {
  if (!db) {
    const error = new Error("DATABASE_URL is not configured");
    Object.assign(error, { status: 503 });
    throw error;
  }
  return db;
}

export * from "./schema";
