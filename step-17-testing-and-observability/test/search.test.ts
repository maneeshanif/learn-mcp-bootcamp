import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import retrievalFile from "../evals/retrieval.json";
import { POLICY_SETS } from "../policies/data";
import { runEval, type EvalFile } from "../scripts/eval-lib";
import { checkVectors, DIMENSIONS, testEmbedder, testEmbedding, toVectorLiteral } from "../src/embed";
import { forTenant } from "../src/db";
import { embedProductDescriptions, replaceDocument, splitIntoPassages } from "../src/policies";
import { SEARCH_PASSAGES_SQL } from "../src/queries";
import { acmeAs, addMember, call, callTool, ensureSchema, makeEnterprise, ownerAs, persona, seedCompany, textOf, tokenFor } from "./helpers";

// Search by meaning (step 8), against the real Neon test branch and the offline test embedder.
// Company "standard" is on the SHARED database; company "acme" has its OWN database (step 7). Each has its own policies.

let standard: Awaited<ReturnType<typeof persona>>; // sara, admin of the shared-tier company
let acme: Awaited<ReturnType<typeof persona>>; // tariq, admin of the dedicated-tier company
let mona: Awaited<ReturnType<typeof persona>>; // a plain member of the shared-tier company
let monaToken: string; // mona's token FOR the shared-tier company (a token speaks for one company)

/** Loads a policy set for a company the way `npm run embed` does, then embeds its product descriptions. */
async function load(orgId: string, set: string, runner: typeof ownerAs) {
  for (const d of POLICY_SETS[set]!) {
    const passages = splitIntoPassages(d.text);
    const vectors = await testEmbedder(passages.map((p) => p.content));
    await runner(orgId, (db) => replaceDocument(db, orgId, { documentId: d.id, title: d.title, updatedBy: "test" }, passages, vectors));
  }
  await runner(orgId, (db) => embedProductDescriptions(db, orgId, testEmbedder));
}

beforeAll(async () => {
  await ensureSchema();
  standard = await persona("sara");
  acme = await persona("tariq");
  mona = await persona("mona");
  await seedCompany(standard.orgId);
  await makeEnterprise(acme.orgId);
  await addMember(standard.orgId, mona.userId, "member");
  monaToken = await tokenFor(mona.userId, standard.orgId);
  await load(standard.orgId, "standard", ownerAs);
  await load(acme.orgId, "acme", acmeAs);
}, 120_000);

const passagesOf = (r: Awaited<ReturnType<typeof callTool>>) => r.structuredContent!.passages as { document: string; line: number; text: string; similarity: number }[];

describe("the embedder", () => {
  it("makes vectors of exactly 1,024 numbers, the same for the same text", async () => {
    const a = testEmbedding("What is the returns rule for opened items?");
    expect(a).toHaveLength(DIMENSIONS);
    expect(testEmbedding("What is the returns rule for opened items?")).toEqual(a);
  });

  it("fails loudly when a vector has the wrong size (a different model) or the count is wrong", () => {
    expect(() => checkVectors([[1, 2, 3]], 1)).toThrow(/expected 1024.*same model/s);
    expect(() => checkVectors([new Array(DIMENSIONS).fill(0)], 2)).toThrow(/1 vector\(s\) for 2/);
    expect(() => checkVectors([new Array(DIMENSIONS).fill(0)], 1)).not.toThrow();
  });

  it("splits a document into one passage per numbered rule, with the line it starts on", () => {
    const passages = splitIntoPassages("# Title\n\n1. First rule\n   continued here.\n2. Second rule\nnot a rule\n3) Third rule");
    expect(passages).toEqual([
      { line: 3, content: "First rule continued here." },
      { line: 5, content: "Second rule" },
      { line: 7, content: "Third rule" },
    ]);
  });
});

describe("search_sales_policy", () => {
  it("returns cited passages: the document, the line and a similarity", async () => {
    const result = await callTool(standard.token, "search_sales_policy", { question: "What is our returns rule for opened items?" });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent!.abstained).toBe(false);
    const top = passagesOf(result)[0]!;
    expect(top).toMatchObject({ document: "returns", line: 4 });
    expect(top.text).toMatch(/Opened items/);
    expect(top.similarity).toBeGreaterThan(0.2);
    expect(textOf(result)).toContain("[returns line 4");
  });

  it("gives each company its OWN rule for the same question", async () => {
    const question = "What is the largest discount I can give without approval?";
    const a = passagesOf(await callTool(standard.token, "search_sales_policy", { question }))[0]!;
    const b = passagesOf(await callTool(acme.token, "search_sales_policy", { question }))[0]!;
    expect(a).toMatchObject({ document: "discounts", line: 3 });
    expect(a.text).toContain("10%");
    expect(b).toMatchObject({ document: "discounts", line: 3 });
    expect(b.text).toContain("5%");
    expect(b.text).not.toContain("10%");
  });

  it("abstains, with no passages, when nothing is close enough", async () => {
    const result = await callTool(standard.token, "search_sales_policy", { question: "What is the company's parental leave policy?" });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent!.abstained).toBe(true);
    expect(passagesOf(result)).toEqual([]);
    expect(textOf(result)).toMatch(/do not cover|ask a manager/i);
  });

  it("takes no company or user: the schema has only the question, and a smuggled company id is ignored", async () => {
    const tools = (await call(standard.token, "tools/list")).result.tools as { name: string; inputSchema: { properties: Record<string, unknown> } }[];
    for (const name of ["search_sales_policy", "find_products", "add_policy_document"]) {
      const keys = Object.keys(tools.find((t) => t.name === name)!.inputSchema.properties);
      expect(keys.filter((k) => /org|company|tenant|user/i.test(k)), `${name} inputs`).toEqual([]);
    }
    // Company A asks, naming company B: it still gets only its own rules.
    const result = await callTool(standard.token, "search_sales_policy", { question: "How many days of credit do approved customers get?", org_id: acme.orgId });
    expect(passagesOf(result)[0]!.text).toContain("30 days");
  });
});

describe("tenant isolation: one company's search never returns another company's passage", () => {
  it("never returns the other company's wording, in either direction (shared and dedicated database)", async () => {
    // These phrases exist ONLY in the other company's documents.
    const acmeOnly = await callTool(standard.token, "search_sales_policy", { question: "distributor rebate programme contract price head office" });
    expect(JSON.stringify(acmeOnly.structuredContent)).not.toMatch(/rebate|distributor|head office/i);
    const standardOnly = await callTool(acme.token, "search_sales_policy", { question: "festive season promotion volume pricing finance team" });
    expect(JSON.stringify(standardOnly.structuredContent)).not.toMatch(/festive|volume pricing/i);
  });

  it("a search that asks for EVERY passage still sees only the caller's own, even through the owner's connection", async () => {
    const vector = toVectorLiteral(testEmbedding("discount returns credit"));
    const fromShared = await forTenant({ connectionString: env.HYPERDRIVE.connectionString, orgId: standard.orgId }, async (db) => (await db.query(SEARCH_PASSAGES_SQL, [standard.orgId, vector, 1000])).rows);
    expect(fromShared).toHaveLength(15);
    // The SQL names company A, but the company set for the transaction is B: row-level security shows nothing of A's.
    const wrongCompany = await forTenant({ connectionString: env.HYPERDRIVE.connectionString, orgId: "org_somebody_else" }, async (db) => (await db.query(SEARCH_PASSAGES_SQL, [standard.orgId, vector, 1000])).rows);
    expect(wrongCompany).toEqual([]);
    // Acme's passages are physically in the other database, and the shared one has none of them.
    const acmeInShared = await ownerAs(acme.orgId, (db) => db.query("SELECT 1 FROM policy_passages WHERE org_id = $1", [acme.orgId]));
    expect(acmeInShared.rowCount).toBe(0);
    const acmeOwn = await acmeAs(acme.orgId, (db) => db.query("SELECT count(*)::int AS n FROM policy_passages WHERE org_id = $1", [acme.orgId]));
    expect(acmeOwn.rows[0].n).toBe(15);
  });

  it("a document one company adds is invisible to the other", async () => {
    const added = await callTool(standard.token, "add_policy_document", { document_id: "secret", title: "Secret rules", text: "# Secret\n\n1. The zebra password is quokka-17." });
    expect(added.isError).toBeFalsy();
    const own = await callTool(standard.token, "search_sales_policy", { question: "zebra password quokka" });
    expect(passagesOf(own)[0]).toMatchObject({ document: "secret", line: 3 });
    const other = await callTool(acme.token, "search_sales_policy", { question: "zebra password quokka" });
    expect(JSON.stringify(other.structuredContent)).not.toContain("quokka");
  });
});

describe("find_products", () => {
  it("finds a product by what it is for, in the caller's catalog", async () => {
    const result = await callTool(standard.token, "find_products", { need: "something to sweeten tea" });
    expect(result.isError).toBeFalsy();
    expect((result.structuredContent!.products as { name: string }[])[0]!.name).toBe("Sugar 1kg");
  });

  it("also finds a product by the words of its name, where meaning alone blurs a size or code (hybrid search)", async () => {
    const result = await callTool(standard.token, "find_products", { need: "1kg ghee" });
    const products = result.structuredContent!.products as { name: string; name_match: boolean }[];
    expect(products[0]).toMatchObject({ name: "Ghee 1kg", name_match: true });
  });

  it("still finds a product by its name when its description was never embedded (regression, 2026-12-10)", async () => {
    // On the live step 17 branch no product had an embedding, and the old query skipped them all, so "rice" and "tea" found nothing.
    await ownerAs(standard.orgId, (db) => db.query("UPDATE products SET description_embedding = NULL WHERE org_id = $1 AND name = 'Tea Leaves 900g'", [standard.orgId]));
    try {
      const result = await callTool(standard.token, "find_products", { need: "tea leaves" });
      expect(result.isError).toBeFalsy();
      const products = result.structuredContent!.products as { name: string; name_match: boolean; similarity: number }[];
      expect(products[0]).toMatchObject({ name: "Tea Leaves 900g", name_match: true, similarity: 0 });
    } finally {
      await load(standard.orgId, "standard", ownerAs);
    }
  });

  it("works the same on the dedicated database, and abstains when nothing fits", async () => {
    const found = await callTool(acme.token, "find_products", { need: "a cold fruit drink" });
    expect((found.structuredContent!.products as { name: string }[]).map((p) => p.name)).toContain("Mango Juice 1L");
    const none = await callTool(acme.token, "find_products", { need: "laptop charger cable" });
    expect(none.structuredContent!.abstained).toBe(true);
  });
});

describe("add_policy_document", () => {
  it("lets an admin add a document and replaces the previous version, passages and all", async () => {
    const first = await callTool(standard.token, "add_policy_document", { document_id: "warranty", title: "Warranty", text: "# Warranty\n\n1. Electronics carry a one year warranty.\n2. Furniture carries a five year warranty." });
    expect(first.structuredContent).toMatchObject({ document: "warranty", passages: 2, replaced: false });
    const again = await callTool(standard.token, "add_policy_document", { document_id: "warranty", title: "Warranty", text: "# Warranty\n\n1. Everything carries a two year warranty." });
    expect(again.structuredContent).toMatchObject({ passages: 1, replaced: true });
    const count = await ownerAs(standard.orgId, (db) => db.query("SELECT count(*)::int AS n FROM policy_passages WHERE org_id = $1 AND document_id = 'warranty'", [standard.orgId]));
    expect(count.rows[0].n).toBe(1);
    const found = await callTool(standard.token, "search_sales_policy", { question: "How long is the warranty on everything?" });
    expect(passagesOf(found)[0]!.text).toContain("two year");
    expect(JSON.stringify(found.structuredContent)).not.toContain("five year");
  });

  it("refuses a plain member with a clear error, and writes nothing", async () => {
    const result = await callTool(monaToken, "add_policy_document", { document_id: "memo", title: "Memo", text: "1. A rule." });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/403 Forbidden.*admin/s);
    const rows = await ownerAs(standard.orgId, (db) => db.query("SELECT 1 FROM policy_documents WHERE org_id = $1 AND document_id = 'memo'", [standard.orgId]));
    expect(rows.rowCount).toBe(0);
  });

  it("returns recoverable errors for a document that is too large, has no rules, or has a bad id", async () => {
    const huge = await callTool(standard.token, "add_policy_document", { document_id: "huge", title: "Huge", text: "1. " + "word ".repeat(300) });
    expect(huge.isError).toBe(true);
    expect(textOf(huge)).toMatch(/characters; the limit is 1000/);
    const tooLong = await callTool(standard.token, "add_policy_document", { document_id: "long", title: "Long", text: Array.from({ length: 150 }, (_, i) => `${i + 1}. Rule number ${i + 1}.`).join("\n") });
    expect(tooLong.isError).toBe(true);
    expect(textOf(tooLong)).toMatch(/limit is 100/);
    const noRules = await callTool(standard.token, "add_policy_document", { document_id: "plain", title: "Plain", text: "Just a paragraph with no numbered rules." });
    expect(textOf(noRules)).toMatch(/numbered rules/);
    const badId = await callTool(standard.token, "add_policy_document", { document_id: "Bad Id!", title: "Bad", text: "1. A rule." });
    expect(badId.isError).toBe(true);
    expect(textOf(badId)).toMatch(/document_id/);
  });
});

describe("the retrieval question set (evals/retrieval.json)", () => {
  it("finds the right passage in the top three and abstains where it should, for both companies", async () => {
    const file = retrievalFile as unknown as EvalFile;
    expect(file.questions).toHaveLength(12);
    const tokens = { standard: standard.token, acme: acme.token } as Record<string, string>;
    const report = await runEval(file, async (company, question) => {
      const result = await callTool(tokens[company]!, "search_sales_policy", { question });
      return { abstained: result.structuredContent!.abstained as boolean, passages: passagesOf(result) };
    });
    console.log(`retrieval (test embedder): found ${report.foundInTopThree}/${report.answerable}, abstained ${report.abstainedCorrectly}/${report.abstainable}`);
    expect(report.failures).toEqual([]);
    expect(report.passed).toBe(true);
  }, 300_000);

  it("fails the build when retrieval gets worse (a search that always answers, and one that never does)", async () => {
    const file = retrievalFile as unknown as EvalFile;
    const never = await runEval(file, async () => ({ abstained: true, passages: [] }));
    expect(never.passed).toBe(false);
    expect(never.foundInTopThree).toBe(0);
    const always = await runEval(file, async () => ({ abstained: false, passages: [{ document: "returns", line: 4, similarity: 0.9 }] }));
    expect(always.passed).toBe(false);
    expect(always.abstainedCorrectly).toBe(0);
  });
});
