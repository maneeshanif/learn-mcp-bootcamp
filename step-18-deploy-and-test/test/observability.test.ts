import { describe, expect, it, vi } from "vitest";
import { errorTypeOf, logEvent, redact, span } from "../src/log";

describe("structured logs (pure)", () => {
  it("drops keys that look like secrets or personal data, at any depth", () => {
    const out = redact({ tool: "x", token: "abc", nested: { password: "p", authorization: "Bearer z", ok: 1 }, email: "a@b.com", connectionString: "postgres://..." }) as Record<string, any>;
    expect(out).toEqual({ tool: "x", nested: { ok: 1 } });
  });
  it("cuts very long strings", () => {
    expect((redact({ note: "x".repeat(500) }) as { note: string }).note.length).toBeLessThan(210);
  });
  it("logs the TYPE of an error, never its message", () => {
    expect(errorTypeOf(Object.assign(new Error("secret detail"), { code: "23505" }))).toBe("23505");
    expect(errorTypeOf(new TypeError("secret detail"))).toBe("TypeError");
  });
  it("writes one JSON line per event with the redaction applied", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    logEvent("tool_call", { tool: "list_orders", orgId: "org_1", token: "nope" });
    const line = JSON.parse(spy.mock.calls[0]![0] as string);
    expect(line).toEqual({ event: "tool_call", tool: "list_orders", orgId: "org_1" });
    spy.mockRestore();
  });
  it("span logs a name and duration, and the error type when the work fails", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(span("db.transaction", { orgId: "org_1" }, async () => { throw new TypeError("boom with data"); })).rejects.toThrow();
    const line = JSON.parse(spy.mock.calls[0]![0] as string);
    expect(line.event).toBe("span");
    expect(line.name).toBe("db.transaction");
    expect(line.errorType).toBe("TypeError");
    expect(JSON.stringify(line)).not.toContain("boom");
    spy.mockRestore();
  });
});
