import { execFileSync } from "node:child_process";
import { checkVectors, EMBEDDING_MODEL, MAX_BATCH, testEmbedder, type Embedder } from "../src/embed";

/**
 * The embedder for scripts that run on YOUR machine (`npm run embed`, `npm run eval:retrieval`): the Workers AI REST API,
 * with the same model the deployed Worker uses through its `AI` binding.
 *
 * Credentials, in this order:
 *   1. WORKERS_AI_API_TOKEN in .dev.vars: a Cloudflare API token with the "Workers AI: Read" permission. It is named
 *      so that Wrangler does NOT pick it up (Wrangler reads CLOUDFLARE_API_TOKEN, and would then deploy with it too).
 *   2. Otherwise your Wrangler login (`npx wrangler login`): `wrangler auth token` prints its short-lived token.
 * CLOUDFLARE_ACCOUNT_ID (not a secret) names the account whose free allowance is used.
 */
function apiToken(): string {
  const fromFile = process.env.WORKERS_AI_API_TOKEN;
  if (fromFile && !fromFile.startsWith("replace-with")) return fromFile;
  // The Windows shell is needed to run npx; the arguments are fixed text, never user input.
  const out = execFileSync("npx", ["wrangler", "auth", "token"], { encoding: "utf8", shell: process.platform === "win32", stdio: ["ignore", "pipe", "ignore"] });
  const token = out.trim().split(/\r?\n/).pop()?.trim();
  if (!token) throw new Error("No Workers AI token. Set WORKERS_AI_API_TOKEN in .dev.vars, or run `npx wrangler login`.");
  return token;
}

export function restEmbedder(): Embedder {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!account) throw new Error("CLOUDFLARE_ACCOUNT_ID is not set. Add it to .dev.vars (it is the id shown by `npx wrangler whoami`).");
  const token = apiToken();
  return async (texts) => {
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += MAX_BATCH) {
      const batch = texts.slice(i, i + MAX_BATCH);
      const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${EMBEDDING_MODEL}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ text: batch }),
      });
      const body = (await response.json().catch(() => null)) as { success?: boolean; errors?: { message: string }[]; result?: { data?: unknown } } | null;
      if (!response.ok || !body?.success) {
        throw new Error(`Workers AI answered ${response.status}: ${body?.errors?.map((e) => e.message).join("; ") ?? "no details"}`);
      }
      vectors.push(...checkVectors(body.result?.data, batch.length));
    }
    return vectors;
  };
}

/** `--embedder test` picks the offline test embedder; the default is the real model. */
export function embedderFromArgs(args: string[]): { embed: Embedder; name: "real" | "test" } {
  const i = args.indexOf("--embedder");
  const name = i >= 0 ? args[i + 1] : "real";
  if (name === "test") return { embed: testEmbedder, name: "test" };
  if (name !== "real") throw new Error(`Unknown embedder "${name}". Use real or test.`);
  return { embed: restEmbedder(), name: "real" };
}
