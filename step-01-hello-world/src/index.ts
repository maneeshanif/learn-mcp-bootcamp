import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { registerTools } from "./tools";

/**
 * The factory. The handler calls it on EVERY request, so each request gets a
 * brand-new McpServer with its own tool registrations. Nothing built here
 * outlives the request it serves.
 */
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  registerTools(server);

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
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
