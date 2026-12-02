import { spawn } from "node:child_process";
import { connectorUrl } from "./connection";

/**
 * `npm run dev`: starts `wrangler dev` with the Hyperdrive binding pointed at the DEV Neon branch,
 * as the connector role. Locally there is no Hyperdrive service, so Wrangler connects straight to
 * the database named in an environment variable. The password is built from .dev.vars at start-up
 * and never written into wrangler.jsonc.
 */
const owner = process.env.OWNER_DEV_URL;
const password = process.env.CONNECTOR_PASSWORD;
if (!owner || !password) {
  console.error("OWNER_DEV_URL and CONNECTOR_PASSWORD must be set in .dev.vars (see .dev.vars.example).");
  process.exit(1);
}
const child = spawn("npx", ["wrangler", "dev"], {
  stdio: "inherit",
  shell: true,
  env: { ...process.env, CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: connectorUrl(owner, password) },
});
child.on("exit", (code) => process.exit(code ?? 0));
