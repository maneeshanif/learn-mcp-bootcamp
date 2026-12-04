import { describe, expect, it } from "vitest";
import { envelopeFor, parseEnvelope, tenantKey, tenantObjectName } from "../../src/tenant";

describe("tenant-scoped helpers", () => {
  const ctx = { orgId: "org-1", userId: "user_9", requestId: "req-1" };

  it("tenantKey always starts with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:org-1:settings");
    expect(tenantKey(ctx, "cache", "orders.v1")).toBe("org:org-1:cache:orders.v1");
  });

  it("tenantKey refuses empty parts, separators and spaces, so a part cannot impersonate another company", () => {
    expect(() => tenantKey(ctx)).toThrow();
    expect(() => tenantKey(ctx, "")).toThrow();
    expect(() => tenantKey(ctx, "org:other:settings")).toThrow();
    expect(() => tenantKey(ctx, "a b")).toThrow();
    expect(() => tenantKey({ orgId: "bad:id" }, "x")).toThrow();
  });

  it("tenantObjectName names a Durable Object by company and user, or by company alone", () => {
    expect(tenantObjectName(ctx)).toBe("org:org-1:user:user_9");
    expect(tenantObjectName(ctx, "company")).toBe("org:org-1");
    expect(() => tenantObjectName({ orgId: "org-1", userId: "a:b" })).toThrow();
  });

  it("the envelope carries company, user and request, and is validated when it arrives", () => {
    const envelope = envelopeFor(ctx);
    expect(envelope).toEqual({ orgId: "org-1", userId: "user_9", requestId: "req-1" });
    expect(parseEnvelope(JSON.parse(JSON.stringify(envelope)))).toEqual(envelope);
    expect(() => parseEnvelope({ orgId: "org-1" })).toThrow();
    expect(() => parseEnvelope(null)).toThrow();
    expect(() => parseEnvelope({ ...envelope, orgId: "x:y" })).toThrow();
  });
});
