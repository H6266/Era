import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const directory = join(dirname(fileURLToPath(import.meta.url)), "../migrations");
const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL must be configured");
}

const pool = new pg.Pool({
  connectionString: databaseUrl,
  max: 1,
  connectionTimeoutMillis: Number(process.env.ERA_DB_CONNECTION_TIMEOUT_MS ?? 3000),
});
let client;

try {
  client = await pool.connect();
  await client.query("SELECT pg_advisory_lock(hashtext('era:schema_migrations'))");
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      filename TEXT NOT NULL UNIQUE,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const files = (await readdir(directory))
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .sort();

  for (const filename of files) {
    const version = filename.slice(0, filename.indexOf("_"));
    const sql = await readFile(join(directory, filename), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const existing = await client.query(
      "SELECT filename, checksum FROM schema_migrations WHERE version = $1",
      [version]
    );

    if (existing.rowCount) {
      const applied = existing.rows[0];
      if (applied.filename !== filename || applied.checksum !== checksum) {
        throw new Error(`Applied migration ${version} has changed; add a new migration instead`);
      }
      continue;
    }

    console.info(`Applying database migration ${filename}`);
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query(
        "INSERT INTO schema_migrations (version, filename, checksum) VALUES ($1, $2, $3)",
        [version, filename, checksum]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      const code = error instanceof Error && "code" in error ? error.code : "UNKNOWN";
      console.error(`Database migration failed: ${filename} (${String(code)})`);
      throw error;
    }
  }

  console.info("Database migrations are up to date");
} finally {
  client?.release(true);
  await pool.end();
}
