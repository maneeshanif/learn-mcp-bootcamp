import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import { toVectorLiteral, type Embedder } from "./embed";
import { documentProblem, replaceDocument, splitIntoPassages, MAX_DOCUMENT_CHARS, MAX_DOCUMENTS } from "./policies";
import { COUNT_DOCUMENTS_SQL, FIND_PRODUCTS_BY_MEANING_SQL, SEARCH_PASSAGES_SQL } from "./queries";
import type { Limiter } from "./rate-limit";
import type { Tenant } from "./tenant";

type Helpers = {
  toolError: (text: string) => { isError: true; content: { type: "text"; text: string }[] };
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | { isError: true; content: { type: "text"; text: string }[] }>;
};

/** What the search tools need besides the database: how to embed text, and the similarity below which they abstain. */
export type SearchDeps = { embed: Embedder; threshold: number; limiter?: Limiter };

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Search by meaning (book lessons 19.13 to 19.15). Like every tool they take NO company or user: the company
 * comes from the verified token through forTenant, so a search can only ever see the signed-in company's rows.
 *
 * The question is embedded BEFORE the transaction opens, so no database connection waits on the embeddings model.
 */
export function registerSearchTools(server: McpServer, database: TenantDatabase, identity: Tenant, deps: SearchDeps, { toolError, safely }: Helpers): void {
  server.registerTool(
    "search_sales_policy",
    {
      title: "Search the company's sales policies",
      description:
        "Search the signed-in company's own sales policy documents (discounts, returns, credit terms and any others an admin added) " +
        "by MEANING, so the question can use any words, such as 'PO' for 'purchase order'. Use it for any question about what the " +
        "company's rules allow: discount limits, returns, refunds, credit and payment terms. Returns up to 3 passages, each with " +
        "its document, line number and similarity (0 to 1). ALWAYS cite the document and line of every passage you use, and answer " +
        "only from the passages returned. If the result says abstained: true, the policies do not cover the question: say so " +
        "plainly and suggest asking a manager. Never answer a policy question from memory or from another company's rules. " +
        "Read-only. For sales numbers use answer_business_question; for products use find_products.",
      inputSchema: z.object({
        question: z.string().trim().min(3).max(500).describe("The user's question, in their own words. Do not shorten it to keywords."),
      }),
      outputSchema: z.object({
        abstained: z.boolean().describe("true when no policy passage is close enough to the question."),
        message: z.string().describe("What to tell the user. Follow it."),
        passages: z.array(
          z.object({
            document: z.string().describe("The document id, for the citation."),
            title: z.string(),
            line: z.number().int().describe("The line of the document the rule starts on, for the citation."),
            text: z.string(),
            similarity: z.number().describe("0 to 1: how close the passage is to the question in meaning."),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question }) =>
      safely("search the sales policies", async () => {
        const [vector] = await deps.embed([question]);
        const rows = await forTenant(database, async (client) =>
          (await client.query<{ document_id: string; title: string; line: number; content: string; similarity: number }>(SEARCH_PASSAGES_SQL, [identity.orgId, toVectorLiteral(vector!), 3])).rows,
        );
        // Abstain unless the BEST passage is close enough. Passages that are individually below the threshold are dropped too.
        const close = rows.filter((r) => r.similarity >= deps.threshold);
        if (close.length === 0) {
          const message = "The company's policies do not cover this question. Tell the user plainly that no policy answers it, and suggest they ask a manager. Do not guess.";
          return { content: [{ type: "text" as const, text: message }], structuredContent: { abstained: true, message, passages: [] } };
        }
        const passages = close.map((r) => ({ document: r.document_id, title: r.title, line: r.line, text: r.content, similarity: round(r.similarity) }));
        const message = "Answer only from these passages and cite the document and line of each one you use.";
        const text = [message, ...passages.map((p) => `[${p.document} line ${p.line}, similarity ${p.similarity}] ${p.text}`)].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { abstained: false, message, passages } };
      }),
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find products in the signed-in company's catalog by what they ARE or are USED FOR, searching their descriptions by meaning " +
        "('something to sweeten tea', 'a cold drink'), and also by the words of the product name, so a size or code such as '1kg ghee' works too. " +
        "Use it when the user describes a need or half a name. Returns up to 5 " +
        "products with name, price (rupees), description and similarity (0 to 1). If abstained: true, nothing in the catalog fits: say " +
        "so. Name the products you recommend exactly as returned. Read-only. To place an order use create_order.",
      inputSchema: z.object({
        need: z.string().trim().min(3).max(300).describe("What the customer wants, in plain words."),
      }),
      outputSchema: z.object({
        abstained: z.boolean(),
        message: z.string(),
        products: z.array(z.object({ name: z.string(), price: z.number(), description: z.string(), similarity: z.number(), name_match: z.boolean().describe("true when the product's name contains every word of the question.") })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ need }) =>
      safely("find products", async () => {
        const [vector] = await deps.embed([need]);
        const rows = await forTenant(database, async (client) =>
          (await client.query<{ name: string; price: number; description: string; similarity: number; word_match: boolean }>(FIND_PRODUCTS_BY_MEANING_SQL, [identity.orgId, toVectorLiteral(vector!), 5, need])).rows,
        );
        // A product whose name contains every word of the question is kept even if its meaning is not close (hybrid search).
        const close = rows.filter((r) => r.word_match || r.similarity >= deps.threshold);
        if (close.length === 0) {
          const message = "No product in the catalog is close to that description. Tell the user nothing matches.";
          return { content: [{ type: "text" as const, text: message }], structuredContent: { abstained: true, message, products: [] } };
        }
        const products = close.map((r) => ({ name: r.name, price: r.price, description: r.description, similarity: round(r.similarity), name_match: r.word_match }));
        const message = "These products match the description. Recommend them by exact name.";
        const text = [message, ...products.map((p) => `- ${p.name}, Rs ${p.price} (similarity ${p.similarity}): ${p.description}`)].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { abstained: false, message, products } };
      }),
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Admin only. Store a policy document for the signed-in company so search_sales_policy can find it. Write the text as numbered " +
        "rules, one per line ('1. First rule', '2. Second rule'): each rule becomes one searchable passage that cites its line. If a " +
        "document with the same document_id exists, the new text REPLACES it (the old passages are removed in the same step). A " +
        "member gets a 403-style error. Do not call it unless the user clearly asked to add or replace a document.",
      inputSchema: z.object({
        document_id: z.string().trim().min(1).max(40).describe("A short id of lowercase letters, digits and dashes, such as 'returns'. Reusing an id replaces that document."),
        title: z.string().trim().min(1).max(200).describe("The document's title, such as 'Returns policy'."),
        text: z.string().min(1).max(MAX_DOCUMENT_CHARS).describe("The document as numbered rules, one per line."),
      }),
      outputSchema: z.object({ document: z.string(), title: z.string(), passages: z.number().int(), replaced: z.boolean() }),
      // Not read-only. It replaces a document, so it is marked destructive; repeating it with the same text changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ document_id, title, text }) => {
      if (identity.role !== "admin") {
        return toolError("403 Forbidden: only company admins can add or replace policy documents. Your role in this company is member. Ask a company admin.");
      }
      const problem = documentProblem(document_id, text);
      if (problem) return toolError(problem);
      const limited = await deps.limiter?.("add_policy_document");
      if (limited) return limited;
      return safely("store the policy document", async () => {
        const passages = splitIntoPassages(text);
        const vectors = await deps.embed(passages.map((p) => p.content));
        const outcome = await forTenant(database, async (client) => {
          const others = (await client.query<{ n: number }>(COUNT_DOCUMENTS_SQL, [identity.orgId, document_id])).rows[0]!.n;
          if (others >= MAX_DOCUMENTS) return { tooMany: true as const };
          return { tooMany: false as const, ...(await replaceDocument(client, identity.orgId, { documentId: document_id, title, updatedBy: identity.userId }, passages, vectors)) };
        });
        if (outcome.tooMany) return toolError(`This company already has ${MAX_DOCUMENTS} documents. Replace an existing one instead of adding another.`);
        const summary = `${outcome.replaced ? "Replaced" : "Added"} "${title}" (${document_id}) with ${passages.length} searchable rule(s).`;
        return {
          content: [{ type: "text" as const, text: summary }],
          structuredContent: { document: document_id, title, passages: passages.length, replaced: outcome.replaced },
        };
      });
    },
  );
}
