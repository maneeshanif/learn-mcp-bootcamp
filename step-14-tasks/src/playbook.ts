import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import type { Tenant } from "./tenant";

/**
 * The company playbook (step 10): three short pieces of plain text an admin writes for THEIR company. The server
 * turns them into the per-company skill `company-playbook` (src/skills.ts).
 *
 * The text is a company admin's words, and the model will read it. So it is bounded hard here (and again by CHECK
 * constraints in migration 0010), and it is only ever shown to the model as quoted data, never as instructions.
 */
const CONTROL = /[\u0000-\u0009\u000B-\u001F\u007F]/; // everything except the line break
const playbookText = (label: string, max: number) =>
  z
    .string()
    .max(max, `${label} can be at most ${max} characters.`)
    .refine((v) => !CONTROL.test(v), `${label} can only contain text and line breaks.`)
    .refine((v) => v.split("\n").length <= 12, `${label} can have at most 12 lines.`);

export const PLAYBOOK_LIMITS = { sales_targets: 600, product_terms: 800, sign_off_steps: 600 } as const;

export const PlaybookChange = z.object({
  sales_targets: playbookText("Sales targets", PLAYBOOK_LIMITS.sales_targets).optional(),
  product_terms: playbookText("Product terms", PLAYBOOK_LIMITS.product_terms).optional(),
  sign_off_steps: playbookText("Sign-off steps", PLAYBOOK_LIMITS.sign_off_steps).optional(),
});
export type PlaybookChange = z.infer<typeof PlaybookChange>;

export type Playbook = {
  sales_targets: string;
  product_terms: string;
  sign_off_steps: string;
  revision: number;
  updated_at: string | null;
};

const READ_SQL = `SELECT s.sales_targets, s.product_terms, s.sign_off_steps, s.playbook_revision AS revision,
                         to_char(s.playbook_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
                    FROM company_settings s WHERE s.org_id = $1`;

// A company that never saved a playbook has no company_settings row yet: the insert creates it with the table's
// defaults for every other setting. An empty string clears a field; an omitted field keeps its value.
const UPSERT_SQL = `INSERT INTO company_settings AS s (org_id, sales_targets, product_terms, sign_off_steps, playbook_revision, playbook_updated_by, playbook_updated_at, updated_by)
                    VALUES ($1, COALESCE($2::text, ''), COALESCE($3::text, ''), COALESCE($4::text, ''), 1, $5, now(), $5)
                    ON CONFLICT (org_id) DO UPDATE SET
                      sales_targets       = COALESCE($2::text, s.sales_targets),
                      product_terms       = COALESCE($3::text, s.product_terms),
                      sign_off_steps      = COALESCE($4::text, s.sign_off_steps),
                      playbook_revision   = s.playbook_revision + 1,
                      playbook_updated_by = $5,
                      playbook_updated_at = now()`;

const EMPTY: Playbook = { sales_targets: "", product_terms: "", sign_off_steps: "", revision: 0, updated_at: null };

/** The caller's company's playbook (empty fields if it never saved one). Row-level security does the scoping, and so does `org_id = $1`. */
export async function readPlaybook(database: TenantDatabase, tenant: Pick<Tenant, "orgId">): Promise<Playbook> {
  return forTenant(database, async (client) => {
    const row = (await client.query<Playbook>(READ_SQL, [tenant.orgId])).rows[0];
    return row ?? EMPTY;
  });
}

/** Saves the fields that were given and returns the new playbook. The caller must already have checked the admin role. */
export async function savePlaybook(database: TenantDatabase, tenant: Pick<Tenant, "orgId" | "userId">, change: PlaybookChange): Promise<Playbook> {
  const clean = (v: string | undefined) => (v === undefined ? null : v.replaceAll("\r\n", "\n").trim());
  return forTenant(database, async (client) => {
    await client.query(UPSERT_SQL, [tenant.orgId, clean(change.sales_targets), clean(change.product_terms), clean(change.sign_off_steps), tenant.userId]);
    return (await client.query<Playbook>(READ_SQL, [tenant.orgId])).rows[0]!;
  });
}

export { READ_SQL as PLAYBOOK_READ_SQL, UPSERT_SQL as PLAYBOOK_UPSERT_SQL };
