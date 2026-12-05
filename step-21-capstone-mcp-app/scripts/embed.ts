import pg from "pg";
import { POLICY_SETS } from "../policies/data";
import { embedProductDescriptions, replaceDocument, splitIntoPassages } from "../src/policies";
import { databaseUrl, TENANT_DATABASES } from "./tenant-databases";
import { embedderFromArgs } from "./workers-ai";

/**
 * Loads the sample policies for one company and embeds its product descriptions.
 *
 * Usage:  npm run embed -- <orgId> <standard|acme> [dev|deploy|test] [binding] [--embedder real|test]
 *   orgId    the company's id in the sign-in database (D1), for example
 *            npx wrangler d1 execute AUTH_DB --remote --command "SELECT id, name FROM organization"
 *   binding  HYPERDRIVE (the shared database, the default) or HYPERDRIVE_ACME (Acme's dedicated database)
 *
 * It connects as the OWNER role, sets the company inside the transaction (as the Worker does), embeds with
 * the real model by default, and replaces each document, so running it twice changes nothing.
 */
const args = process.argv.slice(2).filter((a, i, all) => a !== "--embedder" && all[i - 1] !== "--embedder");
const [orgId, set, target = "dev", binding = "HYPERDRIVE"] = args;
const variable = { dev: "OWNER_DEV_URL", deploy: "OWNER_DEPLOY_URL", test: "OWNER_TEST_URL", staging: "OWNER_STAGING_URL", production: "OWNER_PRODUCTION_URL" }[target];
const dedicated = TENANT_DATABASES.find((d) => d.binding === binding);
const documents = set ? POLICY_SETS[set] : undefined;
if (!orgId || !documents || !variable || !dedicated) {
  console.error(`Usage: npm run embed -- <orgId> <${Object.keys(POLICY_SETS).join("|")}> [dev|deploy|test] [binding] [--embedder real|test]`);
  process.exit(1);
}
const ownerUrl = process.env[variable];
if (!ownerUrl) {
  console.error(`${variable} is not set. Add it to .dev.vars.`);
  process.exit(1);
}
const { embed, name } = embedderFromArgs(process.argv.slice(2));

// Embed first, outside the transaction: a slow or failing model call should not hold a database connection open.
const prepared = await Promise.all(
  documents.map(async (d) => {
    const passages = splitIntoPassages(d.text);
    return { d, passages, vectors: await embed(passages.map((p) => p.content)) };
  }),
);

const client = new pg.Client({ connectionString: databaseUrl(ownerUrl, dedicated.database) });
client.on("error", (error) => console.error("postgres connection error", error));
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  for (const { d, passages, vectors } of prepared) {
    const { replaced } = await replaceDocument(client, orgId, { documentId: d.id, title: d.title, updatedBy: "npm run embed" }, passages, vectors);
    console.log(`${replaced ? "replaced" : "added   "} ${d.id}: ${passages.length} passages`);
  }
  const products = await embedProductDescriptions(client, orgId, embed, true);
  console.log(`embedded ${products} product description(s)`);
  await client.query("COMMIT");
  console.log(`Done for ${orgId} on the ${target} branch (${dedicated.name} database, ${name} embedder).`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
}
