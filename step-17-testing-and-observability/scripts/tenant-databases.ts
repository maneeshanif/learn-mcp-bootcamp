import { connectorUrl } from "./connection";

/**
 * Every database that holds company data. The first is the shared one; each other entry is the dedicated
 * database of one enterprise company, reached through its own Hyperdrive binding (see src/tenant.ts).
 *
 * To add a dedicated company: create its database on each Neon branch, add the binding to wrangler.jsonc
 * and src/tenant.ts, add it here, run `npm run db:migrate:all`, and insert one row in the D1 `tenants` table.
 */
export const TENANT_DATABASES = [
  { name: "shared", binding: "HYPERDRIVE", database: null as string | null },
  { name: "acme (dedicated)", binding: "HYPERDRIVE_ACME", database: "enterprise_acme" as string | null },
];

/** The same Neon branch and role, another database on it. `database: null` keeps the one in the owner URL. */
export function databaseUrl(ownerUrl: string, database: string | null): string {
  if (!database) return ownerUrl;
  const url = new URL(ownerUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

/**
 * Locally there is no Hyperdrive service, so Wrangler (and the test pool) connect each binding straight to the
 * database named in CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING>. Built from the OWNER URL of the
 * branch with the CONNECTOR role's credentials, so local runs have the same permissions as the deployed Worker.
 */
export function localHyperdriveEnv(ownerUrl: string, connectorPassword: string): Record<string, string> {
  return Object.fromEntries(
    TENANT_DATABASES.map((d) => [
      `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${d.binding}`,
      connectorUrl(databaseUrl(ownerUrl, d.database), connectorPassword),
    ]),
  );
}
