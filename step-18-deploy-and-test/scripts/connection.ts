/** The role the Worker connects as. Created by migration 0005. */
export const CONNECTOR_ROLE = "stockroom_app";

/**
 * Turns an OWNER connection string into the CONNECTOR's: same host and database, other
 * user and password. Keeping one place that does this means the owner's password can
 * never be handed to the Worker by mistake.
 */
export function connectorUrl(ownerUrl: string, password: string): string {
  const url = new URL(ownerUrl);
  url.username = CONNECTOR_ROLE;
  url.password = password;
  return url.toString();
}
