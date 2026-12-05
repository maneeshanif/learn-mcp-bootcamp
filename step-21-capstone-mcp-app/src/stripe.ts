import type { PaidPlanId, PlanId } from "./plans";

/**
 * Stripe, in TEST MODE only (step 20). No SDK: three small calls over fetch, and the webhook signature check with Web Crypto.
 * Secrets: STRIPE_SECRET_KEY (sk_test_...) and STRIPE_WEBHOOK_SECRET (whsec_...) are Wrangler secrets. A live key (sk_live_...) is
 * refused here on purpose: this bootcamp never moves real money.
 */
const API = "https://api.stripe.com/v1";

export function assertTestKey(key: string | undefined): string {
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set. Put a TEST key (sk_test_...) in .dev.vars, or `wrangler secret put STRIPE_SECRET_KEY`.");
  if (!key.startsWith("sk_test_")) throw new Error("This bootcamp uses Stripe TEST MODE only. The key must start with sk_test_.");
  return key;
}

/** Stripe wants application/x-www-form-urlencoded with bracket names: line_items[0][price]. */
export function formEncode(fields: Record<string, string>): string {
  return new URLSearchParams(Object.entries(fields)).toString();
}

export type CheckoutSession = { id: string; url: string };

/** Creates a subscription Checkout session. The company is NOT put in metadata: the caller records session id -> company in Neon. */
export async function createCheckoutSession(
  secretKey: string,
  args: { priceId: string; successUrl: string; cancelUrl: string; customerEmail?: string },
  fetcher: typeof fetch = fetch,
): Promise<CheckoutSession> {
  const response = await fetcher(`${API}/checkout/sessions`, {
    method: "POST",
    headers: { authorization: `Bearer ${assertTestKey(secretKey)}`, "content-type": "application/x-www-form-urlencoded" },
    body: formEncode({
      mode: "subscription",
      "line_items[0][price]": args.priceId,
      "line_items[0][quantity]": "1",
      success_url: args.successUrl,
      cancel_url: args.cancelUrl,
      ...(args.customerEmail ? { customer_email: args.customerEmail } : {}),
    }),
  });
  const body = (await response.json().catch(() => null)) as { id?: string; url?: string; error?: { message?: string } } | null;
  if (!response.ok || !body?.id || !body.url) throw new Error(`Stripe could not create the Checkout session (HTTP ${response.status}): ${body?.error?.message ?? "no details"}`);
  return { id: body.id, url: body.url };
}

/** Which plan a Stripe price id means. The ids are public configuration (wrangler vars), not secrets. */
export function planForPrice(priceId: string | undefined, prices: { pro: string; business: string }): PaidPlanId | null {
  if (!priceId) return null;
  if (priceId === prices.pro) return "pro";
  if (priceId === prices.business) return "business";
  return null;
}

// ---- Webhook signature -------------------------------------------------------------------------------------------------------

/** Stripe signs `<timestamp>.<raw body>` with the endpoint secret (HMAC-SHA256). The header is `t=...,v1=...[,v1=...]`. */
export const TOLERANCE_SECONDS = 300;

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison of two hex strings, so the time taken does not say how many leading characters matched. */
function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True only when the header carries a valid signature of THIS raw body, made no more than five minutes ago. */
export async function verifyStripeSignature(rawBody: string, header: string | null, secret: string, nowSeconds: number = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!header || !secret) return false;
  const parts = header.split(",").map((p) => p.trim().split("=") as [string, string]);
  const timestamp = parts.find(([k]) => k === "t")?.[1];
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v ?? "");
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const expected = await hmacHex(secret, `${timestamp}.${rawBody}`);
  return signatures.some((s) => sameHex(s, expected));
}

/** Builds a signature header for a body. The tests use it to play Stripe; the Worker never sends one. */
export async function signStripePayload(rawBody: string, secret: string, nowSeconds: number = Math.floor(Date.now() / 1000)): Promise<string> {
  return `t=${nowSeconds},v1=${await hmacHex(secret, `${nowSeconds}.${rawBody}`)}`;
}

/** What we read of an event. Everything else in Stripe's payload is ignored. */
export type StripeEvent = { id: string; type: string; created: number; data: { object: Record<string, unknown> } };

export function parseStripeEvent(rawBody: string): StripeEvent | null {
  try {
    const e = JSON.parse(rawBody) as Partial<StripeEvent>;
    if (typeof e.id !== "string" || typeof e.type !== "string" || typeof e.created !== "number" || !e.data || typeof e.data.object !== "object" || e.data.object === null) return null;
    return e as StripeEvent;
  } catch {
    return null;
  }
}

export type { PlanId };
