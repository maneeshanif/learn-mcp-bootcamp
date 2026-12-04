/**
 * The fetcher Better Auth's CIMD plugin uses to download a client's metadata
 * document (for example https://chatgpt.com/oauth/client.json).
 *
 * Better Auth ships a Node version that pins the DNS result, but a Worker has
 * no `dns`/`net` modules, so we write the Workers version. What a Worker can
 * enforce is: HTTPS only, no IP-address hosts, no credentials in the URL,
 * a short timeout, and NO redirects. Cloudflare's network also refuses to
 * connect a Worker to private addresses, which covers the special-use ranges
 * the Node version checks by hand. We cannot pin the connected address (the
 * platform does the DNS), and NOTES.md records that limit.
 *
 * Redirects matter because a document that 302s to an internal URL is the
 * classic SSRF trick. Every redirect status is refused except 304 Not
 * Modified: the plugin revalidates a cached document with If-None-Match and
 * a 304 answer is a normal, safe reply.
 */
const REFUSED_REDIRECTS = new Set([301, 302, 303, 307, 308]);
const TIMEOUT_MS = 5000;
const MAX_BYTES = 64 * 1024;

function assertSafeUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("Client metadata URLs must use https.");
  if (url.username || url.password) throw new Error("Client metadata URLs must not contain credentials.");
  // An IP literal (v4 like 1.2.3.4 or v6 like [::1]) skips DNS and could aim at an internal host.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) || url.hostname.startsWith("[")) {
    throw new Error("Client metadata URLs must use a hostname, not an IP address.");
  }
  if (url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname.endsWith(".internal")) {
    throw new Error("Client metadata URLs must not point at a local host.");
  }
  return url;
}

export async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit,
  // Injectable so tests need no network.
  doFetch: typeof fetch = fetch,
): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") throw new Error("Only GET and HEAD are allowed.");
  const raw = input instanceof Request ? input.url : String(input);
  const url = assertSafeUrl(raw);

  const response = await doFetch(url, {
    ...init,
    method,
    redirect: "manual", // never follow: we look at the status ourselves
    signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS),
  });

  if (REFUSED_REDIRECTS.has(response.status)) {
    throw new Error(`Client metadata fetch was redirected (${response.status}); redirects are refused.`);
  }
  // A manual redirect from the runtime can also show up as an opaque redirect.
  if ((response.type as string) === "opaqueredirect") throw new Error("Client metadata fetch was redirected; redirects are refused.");

  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES) throw new Error("Client metadata document is too large.");
  return response;
}
