import { Pool } from "pg";

function positiveInteger(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error("Database pool settings must be positive integers");
  }
  return parsed;
}

export function createDatabasePool(connectionString = process.env.DATABASE_URL): Pool {
  if (!connectionString) {
    throw new Error("DATABASE_URL must be configured");
  }

  const pool = new Pool({
    connectionString,
    max: positiveInteger(process.env.ERA_DB_POOL_MAX, 5),
    idleTimeoutMillis: positiveInteger(process.env.ERA_DB_IDLE_TIMEOUT_MS, 30_000),
    connectionTimeoutMillis: positiveInteger(process.env.ERA_DB_CONNECTION_TIMEOUT_MS, 3_000),
  });
  pool.on("error", (error: NodeJS.ErrnoException) => {
    console.error("Unexpected idle PostgreSQL client error", {
      code: error.code ?? "UNKNOWN",
    });
  });
  return pool;
}
