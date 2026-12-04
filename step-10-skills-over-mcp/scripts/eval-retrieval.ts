import { readFileSync } from "node:fs";
import pg from "pg";
import { POLICY_SETS } from "../policies/data";
import { toVectorLiteral } from "../src/embed";
import { replaceDocument, splitIntoPassages } from "../src/policies";
import { SEARCH_PASSAGES_SQL } from "../src/queries";
import { runEval, type EvalFile } from "./eval-lib";
import { embedderFromArgs } from "./workers-ai";

/**
 * Runs the retrieval question set (evals/retrieval.json) against a Neon branch and prints found-in-the-top-three and
 * correct abstentions, plus the best similarity of every question so you can tune the threshold.
 *
 * Usage:  npm run eval:retrieval -- [dev|test] [--embedder real|test] [--threshold 0.5]
 *
 * It loads the sample policies for two throwaway companies (org_eval_standard and org_eval_acme) with the chosen
 * embedder, then searches as each company with the SAME SQL the search_sales_policy tool runs. With the real model
 * this is the measurement; with the test embedder it is the offline check that CI repeats. Exits 1 when a number
 * drops below the minimums in the file, so a change that makes retrieval worse fails the build.
 */
const args = process.argv.slice(2);
const flagValue = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const target = args[0] && !args[0].startsWith("--") ? args[0] : "dev";
const variable = { dev: "OWNER_DEV_URL", test: "OWNER_TEST_URL" }[target];
const ownerUrl = variable ? process.env[variable] : undefined;
if (!ownerUrl) {
  console.error("Usage: npm run eval:retrieval -- [dev|test] [--embedder real|test] [--threshold 0.5]  (the OWNER URL must be in .dev.vars)");
  process.exit(1);
}
const { embed, name } = embedderFromArgs(args);
const threshold = Number(flagValue("--threshold") ?? (name === "test" ? 0.2 : 0.5));
const file = JSON.parse(readFileSync("evals/retrieval.json", "utf8")) as EvalFile;
const orgs: Record<string, string> = { standard: "org_eval_standard", acme: "org_eval_acme" };

const client = new pg.Client({ connectionString: ownerUrl });
client.on("error", (error) => console.error("postgres connection error", error));
await client.connect();
let exitCode = 0;
try {
  for (const [company, orgId] of Object.entries(orgs)) {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const d of POLICY_SETS[company]!) {
      const passages = splitIntoPassages(d.text);
      await replaceDocument(client, orgId, { documentId: d.id, title: d.title, updatedBy: "eval" }, passages, await embed(passages.map((p) => p.content)));
    }
    await client.query("COMMIT");
  }

  const report = await runEval(file, async (company, question) => {
    const orgId = orgs[company]!;
    const [vector] = await embed([question]);
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const rows = (await client.query<{ document_id: string; line: number; similarity: number }>(SEARCH_PASSAGES_SQL, [orgId, toVectorLiteral(vector!), 3])).rows;
    await client.query("COMMIT");
    const passages = rows.filter((r) => r.similarity >= threshold).map((r) => ({ document: r.document_id, line: r.line, similarity: r.similarity }));
    console.log(`  best ${rows[0]!.similarity.toFixed(3)} (${rows[0]!.document_id}:${rows[0]!.line})  ${passages.length ? "answers" : "abstains"}  [${company}] ${question}`);
    return { abstained: passages.length === 0, passages, best: rows[0]!.similarity };
  });

  console.log(`\nEmbedder: ${name}. Threshold: ${threshold}.`);
  console.log(`Found in the top three: ${report.foundInTopThree} of ${report.answerable}.`);
  console.log(`Abstained correctly:    ${report.abstainedCorrectly} of ${report.abstainable}.`);
  for (const f of report.failures) console.log(`FAIL ${f}`);
  console.log(report.passed ? "PASSED" : `FAILED (needs ${file.minimums.foundInTopThree} found and ${file.minimums.abstainedCorrectly} abstained)`);
  if (!report.passed) exitCode = 1;
} finally {
  await client.end();
}
process.exit(exitCode);
