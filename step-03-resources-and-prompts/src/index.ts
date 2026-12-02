import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { ICON_DATA_URI, ICON_SVG } from "./icon";
import { registerPrompts } from "./prompts";
import { registerResources } from "./resources";
import { registerTools } from "./tools";

/**
 * The factory. The handler calls it on EVERY request, so each request gets a
 * brand-new McpServer with its own tool registrations. Nothing built here
 * outlives the request it serves.
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    title: "Stockroom Step 03",
    version: "1.0.0",
    icons: [{ src: ICON_DATA_URI, mimeType: "image/svg+xml", sizes: ["any"] }],
  });

  // env.NOTES is the Workers KV namespace shared by every copy of the Worker.
  // After a create or delete, tell clients the resource list changed. `handler`
  // is defined below; the factory only runs per request, after it exists.
  registerTools(server, env.NOTES, () => handler.notify.resourcesChanged());
  registerResources(server, env.NOTES);
  registerPrompts(server);

  return server;
}

/**
 * The handler is created ONCE, when the Worker starts. It holds only
 * configuration (the route and the factory), never data about a request, so
 * sharing it across requests is safe.
 *
 * `legacy: "stateless"` (the default, spelled out so it's visible) lets
 * clients that still send the old `initialize` handshake connect: each of
 * their POSTs also gets a fresh server, and no session ID is kept.
 */
const handler = createMcpHandler(createServer, {
  route: "/mcp",
  legacy: "stateless",
});

// Export an object with fetch rather than the handler itself: Wrangler treats
// a function default export as a WorkerEntrypoint class.
export default {
  fetch(request, env, ctx) {
    // The icon is public and static, so it can be fetched and cached freely.
    if (new URL(request.url).pathname === "/icon.svg") {
      return new Response(ICON_SVG, {
        headers: {
          "Content-Type": "image/svg+xml",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
