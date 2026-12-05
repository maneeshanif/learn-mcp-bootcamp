import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import { tenantKey, type Tenant } from "./tenant";

/** What a company may change. Every field is tightly bounded: this is what an admin's words are checked against. */
export const SettingsChange = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/, "Use a three-letter currency code such as PKR, USD or EUR.").optional(),
  fiscal_year_start_month: z.number().int().min(1).max(12).optional(),
  sales_threshold: z.number().min(0).max(1_000_000_000_000).optional(),
});
export type SettingsChange = z.infer<typeof SettingsChange>;

/** What a company's settings look like, plus where the answer came from. */
export type Settings = {
  currency: string;
  fiscal_year_start_month: number;
  sales_threshold: number;
  updated_at: string | null;
  /** The name of the Neon database the answer was read from: proof of which database the company's queries reach. */
  database: string;
};
export type SettingsResult = { settings: Settings; source: "cache" | "database" };

// A KV entry is only a copy. It expires by itself even if nobody ever updates the settings, and an update deletes it.
// KV is eventually consistent: another location may serve the old copy for up to a minute after the delete.
const CACHE_SECONDS = 300;

const READ_SQL = `SELECT s.currency, s.fiscal_year_start_month, s.sales_threshold::float8 AS sales_threshold,
                         to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
                    FROM company_settings s WHERE s.org_id = $1`;

const UPSERT_SQL = `INSERT INTO company_settings AS s (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
                    VALUES ($1, COALESCE($2::text, 'PKR'), COALESCE($3::int, 1), COALESCE($4::numeric, 0), $5)
                    ON CONFLICT (org_id) DO UPDATE SET
                      currency                = COALESCE($2::text, s.currency),
                      fiscal_year_start_month = COALESCE($3::int, s.fiscal_year_start_month),
                      sales_threshold         = COALESCE($4::numeric, s.sales_threshold),
                      updated_by              = $5,
                      updated_at              = now()`;

/** Cache-aside read: the company's own KV key first, then Neon (and refill the cache). */
export async function readSettings(database: TenantDatabase, kv: KVNamespace, tenant: Tenant): Promise<SettingsResult> {
  const key = tenantKey(tenant, "settings");
  const cached = await kv.get<Settings>(key, "json").catch(() => null);
  if (cached && typeof cached.currency === "string") return { settings: cached, source: "cache" };

  const settings = await forTenant(database, async (client) => {
    const row = (await client.query<Omit<Settings, "database">>(READ_SQL, [tenant.orgId])).rows[0];
    const db = (await client.query<{ name: string }>("SELECT current_database() AS name")).rows[0]!.name;
    // A company that never changed anything has no row yet: show the defaults the table would give it.
    const defaults: Omit<Settings, "database"> = { currency: "PKR", fiscal_year_start_month: 1, sales_threshold: 0, updated_at: null };
    return { ...defaults, ...row, database: db } satisfies Settings;
  });
  await kv.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS }).catch((error) => console.error("settings cache write failed", error));
  return { settings, source: "database" };
}

/** Writes the change in Neon (under row-level security), THEN clears the cache so the next read sees it. */
export async function saveSettings(database: TenantDatabase, kv: KVNamespace, tenant: Tenant, change: SettingsChange): Promise<SettingsResult> {
  await forTenant(database, (client) =>
    client.query(UPSERT_SQL, [tenant.orgId, change.currency ?? null, change.fiscal_year_start_month ?? null, change.sales_threshold ?? null, tenant.userId]),
  );
  await kv.delete(tenantKey(tenant, "settings"));
  return readSettings(database, kv, tenant);
}

// ---- Step 20: the cached plan --------------------------------------------------------------------------------------------------
// The company's plan is checked at the start of EVERY tool call, so it is cached here for a minute (the same store and the same
// tenantKey as the settings, so the company is always the start of the key). The Stripe webhook deletes the entry when the plan
// changes. Background work never trusts this cache: it re-reads the database (see backgroundAllowed in billing.ts).
export const PLAN_CACHE_SECONDS = 60;
export type CachedPlan = { plan: string; status: string };

export async function readCachedPlan(kv: KVNamespace, orgId: string): Promise<CachedPlan | null> {
  const raw = await kv.get(tenantKey({ orgId }, "plan"));
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<CachedPlan>;
    return typeof v.plan === "string" && typeof v.status === "string" ? { plan: v.plan, status: v.status } : null;
  } catch {
    return null;
  }
}
export const cachePlan = (kv: KVNamespace, orgId: string, value: CachedPlan) =>
  kv.put(tenantKey({ orgId }, "plan"), JSON.stringify(value), { expirationTtl: PLAN_CACHE_SECONDS });
export const dropCachedPlan = (kv: KVNamespace, orgId: string) => kv.delete(tenantKey({ orgId }, "plan"));
