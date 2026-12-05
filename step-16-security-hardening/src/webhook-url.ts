/**
 * Checks a webhook URL BEFORE it is stored and again before each delivery (step 15). The Worker must never be made to call an
 * internal address on a stranger's behalf (server-side request forgery), and the platform does not promise to block those for us, so:
 *   - https only (no http, no other scheme), no username or password in the URL, the default port only;
 *   - the host must be a real public name: no IP address at all (a name that points at a private address cannot be seen from a
 *     Worker, so the only safe rule for literals is to refuse them), no "localhost", and no internal suffix (.local, .internal, .lan ...);
 *   - the delivery itself never follows a redirect (src/event-consumer.ts), because a redirect could point anywhere.
 * Known limit, stated honestly: a public NAME can still resolve to a private address (DNS rebinding). A Worker cannot look the
 * address up first, so webhooks stay admin-only and the step's notes say so.
 */
export type WebhookCheck = { ok: true; url: string } | { ok: false; reason: string };

const BLOCKED_SUFFIXES = [".local", ".localhost", ".internal", ".lan", ".home", ".corp", ".intranet", ".localdomain", ".test", ".invalid", ".example"];

export function checkWebhookUrl(raw: string): WebhookCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "The webhook address is not a valid URL." };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "The webhook address must start with https://." };
  if (url.username || url.password) return { ok: false, reason: "The webhook address must not contain a username or password." };
  if (url.port && url.port !== "443") return { ok: false, reason: "The webhook address must use the standard https port." };
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") && !host.startsWith("[")) return { ok: false, reason: "The webhook host must be a public domain name." };
  // An IPv6 literal is shown in brackets; an IPv4 literal is four numbers. Both are refused, public or not.
  if (host.startsWith("[") || /^[0-9.]+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return { ok: false, reason: "Use a domain name, not an IP address." };
  if (host === "localhost" || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) return { ok: false, reason: "The webhook host looks like an internal address." };
  if (url.hash) return { ok: false, reason: "The webhook address must not contain a # fragment." };
  return { ok: true, url: url.toString() };
}
