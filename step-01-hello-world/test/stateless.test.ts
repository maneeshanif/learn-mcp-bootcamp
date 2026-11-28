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

describe("stateless MCP server", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person${i}`);

    // Fire all 20 at once so the requests overlap inside the Worker.
    const responses = await Promise.all(
      names.map((name, i) =>
        rpc({
          jsonrpc: "2.0",
          id: i,
          method: "tools/call",
          params: { name: "greet", arguments: { name } },
        }),
      ),
    );

    for (const [i, response] of responses.entries()) {
      expect(response.status).toBe(200);
      const message = await readResult(response);
      // The reply must match the request it answers, not a neighbour's.
      expect(message.id).toBe(i);
      expect(message.result.structuredContent.greeting).toBe(
        `Hello, ${names[i]}! Welcome to Stockroom.`,
      );
    }
  });

  it("never hands out a session ID", async () => {
    const response = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("mcp-session-id")).toBeNull();
    const message = await readResult(response);
    const toolNames = message.result.tools.map((t: { name: string }) => t.name);
    expect(toolNames).toEqual(["greet", "get_time"]);
  });
});
