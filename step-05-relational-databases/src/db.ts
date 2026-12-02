import { Client } from "pg";

/**
 * Runs `work` with a Postgres connection to Neon and always closes it.
 *
 * Why a fresh connection per call: a Worker must not keep state between
 * requests, and a connection is state. (Step 6 puts Hyperdrive in front of Neon
 * so the connection setup is pooled for us.)
 *
 * The error listener matters: if Postgres drops the connection while it is idle,
 * pg emits an "error" event. With no listener that is an unhandled error and the
 * request crashes. With one, we log it and carry on.
 */
export async function withDb<T>(connectionString: string, work: (db: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString });
  client.on("error", (error) => console.error("postgres connection error", error));
  await client.connect();
  try {
    return await work(client);
  } finally {
    // Closing can fail if the connection is already gone; that is fine.
    await client.end().catch(() => {});
  }
}
