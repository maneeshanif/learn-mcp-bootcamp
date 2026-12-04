import type { Client } from "pg";
import { toVectorLiteral, type Embedder } from "./embed";

/**
 * Passages: the unit of search (book lesson 19.13). One numbered rule is one passage, stored with the document
 * it came from and the LINE it starts on, so every answer can say exactly where it came from.
 *
 * No Cloudflare imports here: the Worker (add_policy_document) and the `npm run embed` script share this code.
 */
export type Passage = { line: number; content: string };

export const MAX_DOCUMENT_CHARS = 20_000;
export const MAX_PASSAGES = 100;
export const MAX_PASSAGE_CHARS = 1_000;
/** A company may keep this many documents; a tool call that would add one more is refused. */
export const MAX_DOCUMENTS = 50;

export const DOCUMENT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * Splits a document into one passage per numbered rule ("1. ...", "2) ..."). A rule that continues on indented
 * lines keeps them. Headings and blank lines are not passages. `line` is the line the rule starts on (1-based).
 */
export function splitIntoPassages(text: string): Passage[] {
  const passages: Passage[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let current: Passage | null = null;
  lines.forEach((raw, index) => {
    const start = /^\s{0,3}\d{1,3}[.)]\s+(\S.*)$/.exec(raw);
    if (start) {
      current = { line: index + 1, content: start[1]!.trim() };
      passages.push(current);
    } else if (current && /^\s{2,}\S/.test(raw)) {
      current.content += " " + raw.trim();
    } else {
      current = null;
    }
  });
  return passages;
}

/** Why a document cannot be stored, or null when it can. Written as advice, because a model reads it. */
export function documentProblem(documentId: string, text: string): string | null {
  if (!DOCUMENT_ID.test(documentId)) return "document_id must be 1 to 40 characters: lowercase letters, digits and dashes, starting with a letter or digit (for example 'returns').";
  if (text.length > MAX_DOCUMENT_CHARS) return `The document is ${text.length} characters; the limit is ${MAX_DOCUMENT_CHARS}. Split it into several documents.`;
  const passages = splitIntoPassages(text);
  if (passages.length === 0) return "No numbered rules found. Write the document as numbered rules, one per line: '1. First rule', '2. Second rule'.";
  if (passages.length > MAX_PASSAGES) return `The document has ${passages.length} rules; the limit is ${MAX_PASSAGES}. Split it into several documents.`;
  const long = passages.find((p) => p.content.length > MAX_PASSAGE_CHARS);
  if (long) return `The rule on line ${long.line} is ${long.content.length} characters; the limit is ${MAX_PASSAGE_CHARS}. Split it into shorter rules.`;
  return null;
}

/**
 * Stores a document for the company already set on `client` (inside a forTenant transaction), REPLACING the
 * previous version of the same document: the old passages are deleted with the old document row (ON DELETE
 * CASCADE), then the new ones are inserted. Because it all happens in one transaction, a search never sees a
 * half-replaced document. Returns whether an older version existed.
 */
export async function replaceDocument(
  client: Client,
  orgId: string,
  doc: { documentId: string; title: string; updatedBy: string | null },
  passages: Passage[],
  vectors: number[][],
): Promise<{ replaced: boolean }> {
  if (passages.length !== vectors.length) throw new Error("Each passage needs exactly one vector.");
  const deleted = await client.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2", [orgId, doc.documentId]);
  await client.query("INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, $4)", [orgId, doc.documentId, doc.title, doc.updatedBy]);
  await client.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
     SELECT $1, $2, t.line, t.content, t.embedding::vector
       FROM unnest($3::int[], $4::text[], $5::text[]) AS t(line, content, embedding)`,
    [orgId, doc.documentId, passages.map((p) => p.line), passages.map((p) => p.content), vectors.map(toVectorLiteral)],
  );
  return { replaced: (deleted.rowCount ?? 0) > 0 };
}

/** Embeds every product description of the company set on `client` that has none yet (or all of them with `all`). */
export async function embedProductDescriptions(client: Client, orgId: string, embed: Embedder, all = false): Promise<number> {
  const rows = (
    await client.query<{ product_id: string; description: string }>(
      `SELECT product_id::text AS product_id, description FROM products
        WHERE org_id = $1 AND description IS NOT NULL ${all ? "" : "AND description_embedding IS NULL"} ORDER BY product_id`,
      [orgId],
    )
  ).rows;
  if (rows.length === 0) return 0;
  const vectors = await embed(rows.map((r) => r.description));
  await client.query(
    `UPDATE products p SET description_embedding = t.embedding::vector
       FROM unnest($2::bigint[], $3::text[]) AS t(product_id, embedding)
      WHERE p.org_id = $1 AND p.product_id = t.product_id`,
    [orgId, rows.map((r) => r.product_id), vectors.map(toVectorLiteral)],
  );
  return rows.length;
}
