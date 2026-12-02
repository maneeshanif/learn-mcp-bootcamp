import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const MCP_URL = "https://example.com/mcp";

/** POST one JSON-RPC message to /mcp, the way a client would. */
async function rpc(body: unknown): Promise<Response> {
  return exports.default.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    }),
  );
}

/** The server answers as a server-sent event, so pull the JSON out of `data:`. */
async function readResult(response: Response) {
  const text = await response.text();
  const dataLine = text.split("\n").find((line) => line.startsWith("data:"));
  if (!dataLine) throw new Error(`No data line in response: ${text}`);
  return JSON.parse(dataLine.slice("data:".length).trim());
}

let nextId = 1;
/** Call one tool and return its result object (content, isError). */
async function callTool(name: string, args: Record<string, unknown>) {
  const response = await rpc({
    jsonrpc: "2.0",
    id: nextId++,
    method: "tools/call",
    params: { name, arguments: args },
  });
  expect(response.status).toBe(200);
  const message = await readResult(response);
  return message.result as {
    isError?: boolean;
    content: { text: string }[];
    structuredContent?: Record<string, any>;
  };
}

const textOf = (result: { content: { text: string }[] }) => result.content[0]!.text;

async function create(account: string, body: string, kind = "call") {
  const result = await callTool("create_note", { account, body, kind });
  expect(result.isError).toBeFalsy();
  return result.structuredContent as { id: string; account: string; body: string; kind: string };
}

describe("notes tools", () => {
  it("serves the Stockroom icon at /icon.svg", async () => {
    const response = await exports.default.fetch(new Request("https://example.com/icon.svg"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(await response.text()).toContain("<svg");
  });

  it("lists exactly the four notes tools and no session ID", async () => {
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(response.headers.get("mcp-session-id")).toBeNull();
    const message = await readResult(response);
    const names = message.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(["list_notes", "get_note", "create_note", "delete_note"]);
  });

  it("marks reads read-only and delete_note destructive, and gives every tool an output schema", async () => {
    const response = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const { tools } = (await readResult(response)).result;
    const byName = Object.fromEntries(tools.map((t: { name: string }) => [t.name, t]));
    expect(byName.list_notes.annotations.readOnlyHint).toBe(true);
    expect(byName.get_note.annotations.readOnlyHint).toBe(true);
    expect(byName.create_note.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.delete_note.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const tool of tools) expect(tool.outputSchema).toBeTruthy();
  });

  it("saves a note and reads it back through a separate request", async () => {
    const saved = await create("Karachi Foods", "Called Ali, wants a price list on Friday.");
    expect(saved.id).toMatch(/^note_[a-z0-9]{12}$/);

    // A different request means a different server instance: only KV links them.
    const fetched = await callTool("get_note", { id: saved.id });
    expect(fetched.structuredContent?.body).toBe("Called Ali, wants a price list on Friday.");
  });

  it("puts the note IDs in the text too, for hosts that never show structuredContent", async () => {
    const saved = await create("Text Check Ltd", "Wants a quote.");
    const result = await callTool("list_notes", { account: "Text Check Ltd" });
    expect(textOf(result)).toContain(saved.id);
    expect(textOf(result)).toContain("Text Check Ltd");
    expect(textOf(result)).toContain("No more pages.");
  });

  it("lists notes and filters by account, ignoring case", async () => {
    await create("Lahore Traders", "Asked for a bulk discount.", "email");
    const result = await callTool("list_notes", { account: "lahore traders" });
    const { notes } = result.structuredContent!;
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every((n: { account: string }) => n.account === "Lahore Traders")).toBe(true);
    expect(notes[0].body).toBeUndefined(); // summaries carry a preview, not the full body
  });

  it("deletes a note, and a second delete says it was not found", async () => {
    const saved = await create("Multan Mart", "Left a voicemail.");
    expect(textOf(await callTool("delete_note", { id: saved.id }))).toContain("Deleted");
    const again = await callTool("delete_note", { id: saved.id });
    expect(again.isError).toBe(true);
    const gone = await callTool("get_note", { id: saved.id });
    expect(gone.isError).toBe(true);
  });

  it("keeps 20 concurrent creates apart", async () => {
    const saved = await Promise.all(
      Array.from({ length: 20 }, (_, i) => create("Concurrent Co", `Note number ${i}`)),
    );
    expect(new Set(saved.map((n) => n.id)).size).toBe(20);
    saved.forEach((n, i) => expect(n.body).toBe(`Note number ${i}`));
  });

  it("tells the model how to recover from a missing note", async () => {
    for (const tool of ["get_note", "delete_note"]) {
      const result = await callTool(tool, { id: "note_aaaaaaaaaaaa" });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("note_aaaaaaaaaaaa was not found");
      expect(textOf(result)).toContain("list_notes");
    }
  });

  it("returns a tool error, not a protocol error, for invalid input", async () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ["get_note", { id: "abc" }, "list_notes"],
      ["get_note", {}, "id"],
      ["create_note", { account: "X", kind: "gossip", body: "hi" }, "kind must be one of: call, meeting, email, follow_up, other"],
      ["create_note", { account: "X", body: "   " }, "body cannot be empty"],
      ["list_notes", { limit: 500 }, "nextCursor"],
    ];
    for (const [tool, args, hint] of cases) {
      const result = await callTool(tool, args);
      expect(result.isError, `${tool} ${JSON.stringify(args)}`).toBe(true);
      expect(textOf(result)).toContain(hint);
    }
  });
});

/** Send any JSON-RPC request and return the whole message (result or error). */
async function call(method: string, params: Record<string, unknown> = {}) {
  const response = await rpc({ jsonrpc: "2.0", id: nextId++, method, params });
  expect(response.status).toBe(200);
  return readResult(response);
}

describe("notes as resources", () => {
  it("lists a new note as a note:// resource", async () => {
    const note = await create("Resource Foods", "Wants the spring price list.", "email");
    const message = await call("resources/list");
    const found = message.result.resources.find((r: { uri: string }) => r.uri === `note://${note.id}`);
    expect(found).toBeTruthy();
    expect(found.title).toContain("Resource Foods");
    expect(found.mimeType).toBe("text/markdown");
  });

  it("reads the note text with resources/read", async () => {
    const note = await create("Read Foods", "Call back on Friday.", "follow_up");
    const message = await call("resources/read", { uri: `note://${note.id}` });
    const [content] = message.result.contents;
    expect(content.uri).toBe(`note://${note.id}`);
    expect(content.text).toContain("Read Foods");
    expect(content.text).toContain("Call back on Friday.");
  });

  it("stops listing a note after it is deleted", async () => {
    const note = await create("Gone Foods", "Temporary.");
    await callTool("delete_note", { id: note.id });
    const message = await call("resources/list");
    const uris = message.result.resources.map((r: { uri: string }) => r.uri);
    expect(uris).not.toContain(`note://${note.id}`);
  });

  it("returns error -32602, not empty contents, for a missing or malformed note", async () => {
    for (const uri of ["note://note_aaaaaaaaaaaa", "note://not-an-id"]) {
      const message = await call("resources/read", { uri });
      expect(message.error, uri).toBeTruthy();
      expect(message.error.code).toBe(-32602);
      expect(message.result).toBeUndefined();
    }
  });

  it("advertises the note:// template in resources/templates/list", async () => {
    const message = await call("resources/templates/list");
    expect(message.result.resourceTemplates.map((t: { uriTemplate: string }) => t.uriTemplate)).toContain("note://{id}");
  });
});

describe("summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const message = await call("prompts/list");
    const prompt = message.result.prompts.find((p: { name: string }) => p.name === "summarize_notes");
    expect(prompt).toBeTruthy();
    expect(prompt.arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);
  });

  it("tells the model to use the notes tools and resources", async () => {
    const message = await call("prompts/get", { name: "summarize_notes", arguments: {} });
    const text = message.result.messages[0].content.text as string;
    expect(message.result.messages[0].role).toBe("user");
    for (const word of ["list_notes", "get_note", "note://", "nextCursor", "Include every account"]) {
      expect(text).toContain(word);
    }
  });

  it("narrows the request when a tag is given", async () => {
    const message = await call("prompts/get", { name: "summarize_notes", arguments: { tag: "Karachi Foods" } });
    const text = message.result.messages[0].content.text as string;
    expect(text).toContain('"Karachi Foods"');
    expect(text).not.toContain("Include every account");
  });

  it("rejects a tag that is too long with -32602", async () => {
    const message = await call("prompts/get", { name: "summarize_notes", arguments: { tag: "x".repeat(101) } });
    expect(message.error.code).toBe(-32602);
  });
});
