import pg from "pg";
import { toVectorLiteral } from "../src/embed";
import { FIND_PRODUCTS_BY_MEANING_SQL } from "../src/queries";
import { embedderFromArgs } from "./workers-ai";

/**
 * Is search by words worth adding beside search by meaning? Asks three product-code questions (a name with its size,
 * which an embedding can blur) both ways and prints the top product of each, so you can compare.
 * Usage:  npm run hybrid-check -- [orgId]   (dev branch; the company must have run `npm run embed`; default org_demo)
 */
const orgId = process.argv[2] ?? "org_demo";
const url = process.env.OWNER_DEV_URL;
if (!url) throw new Error("OWNER_DEV_URL is not set.");
const { embed } = embedderFromArgs([]);
const questions = [
  { ask: "Salt 800g", expect: "Salt 800g" },
  { ask: "1kg ghee", expect: "Ghee 1kg" },
  { ask: "Tea Leaves 900g", expect: "Tea Leaves 900g" },
];
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  for (const q of questions) {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const [vector] = await embed([q.ask]);
    const byMeaning = (await client.query<{ name: string; similarity: number }>(FIND_PRODUCTS_BY_MEANING_SQL, [orgId, toVectorLiteral(vector!), 3])).rows;
    // Search by words: Postgres full-text search over the name and description.
    const byWords = (
      await client.query<{ name: string }>(
        `SELECT name FROM products WHERE org_id = $1
            AND to_tsvector('simple', name || ' ' || coalesce(description, '')) @@ plainto_tsquery('simple', $2)
          ORDER BY name LIMIT 3`,
        [orgId, q.ask],
      )
    ).rows;
    await client.query("ROLLBACK");
    console.log(`"${q.ask}" (expected ${q.expect})`);
    console.log(`  meaning: ${byMeaning.map((r) => `${r.name} ${r.similarity.toFixed(2)}`).join(" | ")}`);
    console.log(`  words:   ${byWords.map((r) => r.name).join(" | ") || "(nothing)"}`);
  }
} finally {
  await client.end();
}
