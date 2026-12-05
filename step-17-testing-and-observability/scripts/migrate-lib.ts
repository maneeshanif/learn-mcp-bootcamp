import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { CONNECTOR_ROLE } from "./connection";

/**
 * A deliberately small migration runner. It applies the numbered .sql files in
 * db/migrations/ in name order, each inside its own transaction, and records
 * every file it has applied in the `schema_migrations` table, so running it
 * again only applies the files that are new.
 *
 * Why not a big tool: a learner can read all of it, and Neon/Postgres already
 * gives us what matters (transactions that include DDL).
 */
const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "../db/migrations");

export async function applyMigrations(
  connectionString: string,
  log: (message: string) => void = console.log,
  connectorPassword?: string,
): Promise<string[]> {
  const client = new pg.Client({ connectionString });
  // A dropped connection becomes a logged error instead of an unhandled one.
  client.on("error", (error) => console.error("postgres connection error", error));
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         filename   text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const done = new Set((await client.query<{ filename: string }>("SELECT filename FROM schema_migrations")).rows.map((r) => r.filename));
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      if (done.has(file)) {
        log(`skip   ${file} (already applied)`);
        continue;
      }
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed and was rolled back: ${(error as Error).message}`);
      }
      applied.push(file);
      log(`apply  ${file}`);
    }
    // The connector role is created WITHOUT a password by migration 0005 (so no secret is committed).
    // Give it the password from .dev.vars, on every run, so every branch has the same one.
    if (connectorPassword) {
      await client.query(`ALTER ROLE ${CONNECTOR_ROLE} PASSWORD ${pg.escapeLiteral(connectorPassword)}`);
    }
  } finally {
    await client.end();
  }
  return applied;
}

/** Drops everything this project creates, so a test database can be rebuilt from nothing. Never point this at real data. */
export async function resetDatabase(connectionString: string): Promise<void> {
  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error("postgres connection error", error));
  await client.connect();
  try {
    await client.query("DROP SCHEMA IF EXISTS staging CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await client.end();
  }
}
