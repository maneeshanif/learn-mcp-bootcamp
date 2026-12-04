import type { TenantDatabase } from "./db";
import { DATABASE_BINDINGS, type DatabaseBinding, type Tenant } from "./tenant";

/**
 * The tenant router: the ONE place that turns a tenant into a database (book lesson 19.7).
 *
 *   shared tier      -> env.HYPERDRIVE       (one database, many companies, row-level security)
 *   enterprise tier  -> env.HYPERDRIVE_ACME  (this company's own Neon database)
 *
 * Tools receive the result as a TenantDatabase and call forTenant() on it; they never see the tier or the
 * binding name. Even in a dedicated database the company is still set for the transaction and the rows still
 * carry org_id, so the same SQL, the same policies and the same migrations work in both.
 */
export function databaseFor(tenant: Pick<Tenant, "orgId" | "dbBinding">, env: Pick<Env, DatabaseBinding>): TenantDatabase {
  const binding = tenant.dbBinding;
  if (!(DATABASE_BINDINGS as readonly string[]).includes(binding)) throw new Error("Unknown database binding.");
  const hyperdrive = env[binding];
  if (!hyperdrive) throw new Error("This company's database is not available on this deployment.");
  return { connectionString: hyperdrive.connectionString, orgId: tenant.orgId };
}
