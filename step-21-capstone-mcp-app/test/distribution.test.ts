import { beforeAll, describe, expect, it } from "vitest";
import { call, ensureSchema, persona } from "./helpers";

// Pre-flight for a directory listing (step 20): the machine-checkable rules of the vendored directory checklist
// (.claude/skills/build-mcp-app/references/directory-checklist.md). The rest (screenshots, policies, a test account) is in DISTRIBUTION.md.

type Tool = { name: string; description?: string; annotations?: Record<string, unknown>; _meta?: { ui?: { visibility?: string[]; resourceUri?: string } } };
let tools: Tool[];

beforeAll(async () => {
  await ensureSchema();
  const reviewer = await persona("dist-reviewer", { plan: "business" });
  tools = (await call(reviewer.token, "tools/list")).result.tools as Tool[];
});

describe("directory pre-flight", () => {
  it("names are at most 64 characters, in snake_case", () => {
    for (const t of tools) expect(t.name, t.name).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
  });
  it("every tool has annotations.title and says whether it only reads", () => {
    for (const t of tools) {
      expect(typeof t.annotations?.title, `${t.name} annotations.title`).toBe("string");
      expect(typeof t.annotations?.readOnlyHint, `${t.name} readOnlyHint`).toBe("boolean");
    }
  });
  it("a tool that writes says whether it destroys or repeats, and a read-only one does not claim to destroy", () => {
    for (const t of tools) {
      if (t.annotations?.readOnlyHint === false) expect(typeof t.annotations.destructiveHint, `${t.name} destructiveHint`).toBe("boolean");
      if (t.annotations?.readOnlyHint === true) expect(t.annotations.destructiveHint, `${t.name}`).not.toBe(true);
    }
  });
  it("the billing tools never ask for card details and the upgrade tool says it opens Stripe's page", () => {
    const upgrade = tools.find((t) => t.name === "upgrade_plan")!;
    expect(upgrade.description).toContain("never in the chat");
    expect(upgrade.description!.toLowerCase()).toContain("never ask the user for card details");
    expect(tools.find((t) => t.name === "get_my_plan")!.annotations?.readOnlyHint).toBe(true);
  });
  it("widget helper tools are hidden from the model", () => {
    const helper = tools.find((t) => t.name === "list_order_form_options")!;
    expect(helper._meta?.ui?.visibility).toEqual(["app"]);
  });
});
