import { z } from "zod";
import { parseEnvelope, type TenantEnvelope } from "./tenant";

/** Limits that keep one import small enough for the model's context and for a queue message (128 KB). */
export const MAX_CSV_CHARS = 200_000;
export const MAX_ROWS = 2000;
export const BATCH_SIZE = 50;
/** The columns, in this order. order_date may be empty (today is used). */
export const CSV_HEADER = ["order_date", "customer", "product", "quantity"] as const;

export type ImportRow = { row: number; order_date: string; customer: string; product: string; quantity: string };

/** What goes on the queue: the tenant envelope (step 7), the import it belongs to and up to 50 rows. */
export type ImportMessage = { kind: "import_batch"; envelope: TenantEnvelope; importId: string; rows: ImportRow[] };

/**
 * Parses one line of CSV: commas separate fields, and a field in double quotes may hold commas and "" for a quote.
 * Returns null when a quote is never closed.
 */
export function splitCsvLine(line: string): string[] | null {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") {
      out.push(field);
      field = "";
    } else field += ch;
  }
  if (quoted) return null;
  out.push(field);
  return out.map((f) => f.trim());
}

export type ParsedCsv = { ok: true; rows: ImportRow[] } | { ok: false; error: string };

/** Checks the size, the header and the number of rows. Row CONTENT (is the customer real?) is checked by the consumer. */
export function parseOrdersCsv(text: string): ParsedCsv {
  if (text.length > MAX_CSV_CHARS) return { ok: false, error: `The CSV is ${text.length} characters; the limit is ${MAX_CSV_CHARS}. Split it into smaller imports.` };
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length === 0) return { ok: false, error: "The CSV is empty." };
  const header = splitCsvLine(lines[0]!);
  if (!header || header.length !== CSV_HEADER.length || header.some((h, i) => h.toLowerCase() !== CSV_HEADER[i])) {
    return { ok: false, error: `The first line must be exactly this header: ${CSV_HEADER.join(",")}` };
  }
  if (lines.length === 1) return { ok: false, error: "The CSV has a header but no rows." };
  if (lines.length - 1 > MAX_ROWS) return { ok: false, error: `The CSV has ${lines.length - 1} rows; the limit is ${MAX_ROWS}. Split it into smaller imports.` };
  const rows: ImportRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    // A malformed line is NOT refused here: it becomes a failed row, with the row number, so the user sees which line to fix.
    const fields = splitCsvLine(lines[i]!);
    rows.push({
      row: i,
      order_date: fields?.[0] ?? "",
      customer: fields?.[1] ?? "",
      product: fields?.[2] ?? "",
      quantity: fields && fields.length === CSV_HEADER.length ? (fields[3] ?? "") : "\u0000bad-line",
    });
  }
  return { ok: true, rows };
}

export function batchesOf<T>(items: T[], size: number = BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The order reference of a row. The same import and row always give the same reference, which makes a retry safe. */
export const orderRefFor = (importId: string, row: number) => `IMP-${importId}-${row}`;

/** A message from the queue is not trusted until it parses. */
const RowSchema = z.object({ row: z.number().int().min(1).max(MAX_ROWS), order_date: z.string().max(40), customer: z.string().max(300), product: z.string().max(300), quantity: z.string().max(40) });
export function parseImportMessage(body: unknown): ImportMessage {
  const value = body as { kind?: unknown; envelope?: unknown; importId?: unknown; rows?: unknown } | null;
  if (!value || value.kind !== "import_batch") throw new Error("Not an import batch message.");
  const envelope = parseEnvelope(value.envelope); // throws when the tenant envelope is missing or malformed
  const importId = z.string().regex(/^[a-z0-9]{8,32}$/).parse(value.importId);
  const rows = z.array(RowSchema).min(1).max(BATCH_SIZE).parse(value.rows);
  return { kind: "import_batch", envelope, importId, rows };
}

/** Why a row is bad, in words for the CSV's author, or null when it can be tried. */
export function rowProblem(row: ImportRow): string | null {
  if (row.quantity.startsWith("\u0000")) return "the line is not valid CSV (an unclosed quote, or the wrong number of columns)";
  if (!row.customer) return "customer is empty";
  if (!row.product) return "product is empty";
  if (!/^[0-9]{1,5}$/.test(row.quantity) || Number(row.quantity) < 1 || Number(row.quantity) > 10_000) return "quantity must be a whole number from 1 to 10000";
  if (row.order_date && !/^\d{4}-\d{2}-\d{2}$/.test(row.order_date)) return "order_date must be YYYY-MM-DD (or empty for today)";
  if (row.order_date && row.order_date > new Date().toISOString().slice(0, 10)) return "order_date is in the future";
  return null;
}

// ---- SQL. Every statement filters by org_id itself (a test checks it), on top of row-level security. ----------

export const INSERT_IMPORT_SQL = `
  INSERT INTO imports (org_id, import_id, started_by, total_rows)
  VALUES ($1, $2, $3, $4)`;

export const GET_IMPORT_SQL = `
  SELECT import_id, started_by, status, total_rows, rows_done, rows_failed, refused_reason,
         to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
    FROM imports
   WHERE org_id = $1 AND import_id = $2`;

export const LIST_IMPORTS_SQL = `
  SELECT import_id, status, total_rows, rows_done, rows_failed,
         to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
    FROM imports
   WHERE org_id = $1 AND started_by = $2
   ORDER BY created_at DESC, import_id
   LIMIT 5`;

/** Claims one row. Zero rows back means a retry: the row was already dealt with, so skip it. */
export const CLAIM_ROW_SQL = `
  INSERT INTO import_rows (org_id, import_id, row_no, status, detail)
  VALUES ($1, $2, $3, $4, $5)
  ON CONFLICT (org_id, import_id, row_no) DO NOTHING
  RETURNING row_no`;

export const SET_ROW_SQL = `
  UPDATE import_rows SET status = $4, detail = $5
   WHERE org_id = $1 AND import_id = $2 AND row_no = $3`;

export const FAILED_ROWS_SQL = `
  SELECT row_no, detail FROM import_rows
   WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
   ORDER BY row_no
   LIMIT $3`;

/** The order of one row, idempotent: the same reference is never saved twice. */
export const IMPORT_ORDER_SQL = `
  INSERT INTO orders (org_id, order_ref, customer_id, order_date, created_by)
  VALUES ($1, $2, $3::bigint, $4::date, $5)
  ON CONFLICT (org_id, order_ref) DO NOTHING
  RETURNING order_id::text AS order_id`;

/** Brings the counters up to date from the rows, and finishes the import when every row has been dealt with. */
export const REFRESH_IMPORT_SQL = `
  UPDATE imports i
     SET rows_done   = c.done,
         rows_failed = c.failed,
         status      = CASE WHEN i.status = 'running' AND c.done + c.failed >= i.total_rows THEN 'finished' ELSE i.status END,
         finished_at = CASE WHEN i.status = 'running' AND c.done + c.failed >= i.total_rows THEN now() ELSE i.finished_at END
    FROM (SELECT count(*) FILTER (WHERE status = 'done')::int AS done, count(*) FILTER (WHERE status = 'failed')::int AS failed
            FROM import_rows WHERE org_id = $1 AND import_id = $2) c
   WHERE i.org_id = $1 AND i.import_id = $2`;

export const REFUSE_IMPORT_SQL = `
  UPDATE imports
     SET status = 'refused', refused_reason = $3, finished_at = now()
   WHERE org_id = $1 AND import_id = $2 AND status = 'running'`;
