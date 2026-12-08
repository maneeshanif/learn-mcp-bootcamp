# Step 01 notes

**Live MCP URL:** https://learn-mcp-step-01.manees7865.workers.dev/mcp

A minimal remote MCP server on Cloudflare Workers over Streamable HTTP, with no auth yet. It has two read-only tools: `greet` and `get_time`. Screenshots of both tools being called: `claude.png` (Claude) and `chatgpt.png` (ChatGPT).

## How it is built

- `src/index.ts` creates the handler **once** at module level with `createMcpHandler(createServer, { route: "/mcp" })` from `agents/mcp/server`, and exports `{ fetch }`. The handler holds only configuration, never request data.
- `createServer()` is the factory. It builds a **new** `McpServer` and registers the tools on **every** request, so nothing about a request outlives it and any copy of the Worker can answer any request. There are no sessions and no `mcp-session-id` header.
- `src/tools.ts` defines `greet` (required `name`, 1 to 100 characters) and `get_time` (optional IANA `timezone`, default UTC; an unknown zone returns a clear `isError` result). Both are marked `readOnlyHint: true`.
- `legacy: "stateless"` is set on the handler so clients that still send the old `initialize` handshake can connect. It is still stateless: each request gets a fresh server.
- Not tested: a request in the new 2026-07-28 format (no `initialize`). Only the old-style handshake was exercised, locally and live.

## Connector icon

`icon.svg` and `icon.png` (512 px) are the Stockroom icon, a pair of shelves with stock boxes. The same SVG lives in `src/icon.ts`, which is the copy the Worker uses: it is declared in the server info (`icons`, as a data URI) and served at `/icon.svg`. Claude and ChatGPT may ignore the server's own icon and show a generic one. If so, upload `icon.png` where the app lets you set a connector icon.

## Run, test and deploy

Run everything from inside `step-01-hello-world/`.

```powershell
npm install
npm run dev          # local Worker at http://127.0.0.1:8787/mcp
npm run typecheck    # wrangler types && tsc
npm test             # Vitest in the Workers runtime
npx wrangler login   # first time only: sign in and click Allow in the browser
npm run deploy       # publishes https://learn-mcp-step-01.<your-subdomain>.workers.dev
```

To try it with the MCP Inspector, keep `npm run dev` running, then in a second window run `npx @modelcontextprotocol/inspector`. Choose **Streamable HTTP**, enter `http://127.0.0.1:8787/mcp`, click **Connect**, then open **Tools**.

To try it with curl (the answer comes back as a server-sent event):

```powershell
curl.exe -s -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" https://learn-mcp-step-01.manees7865.workers.dev/mcp -d '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}'
```

## Tests

`test/stateless.test.ts` sends 20 concurrent `greet` calls and checks that each reply matches its own request (id and name). It also checks that no session ID is returned and that both tools are listed. When I temporarily shared one `McpServer` across requests, the concurrency test failed with HTTP 500, so the test does catch that mistake. I did not investigate the exact cause. One `McpServer` can be connected to only one transport at a time, and the handler gives each request its own.

## Things to know

- Version pins: `agents@0.34.1` needs exactly `@modelcontextprotocol/server@2.4.0` (the Cloudflare docs example shows an older 2.3.1). `@cloudflare/vitest-pool-workers@0.23.0` needs Vitest 4, not Vitest 5.
- `vitest.config.ts` sets `compatibilityDate: "2026-08-22"` for tests only, because the workerd bundled with the test pool is older than the one in Wrangler and rejects `2026-11-28`. The deployed Worker uses the date in `wrangler.jsonc`.
- `@cloudflare/vitest-pool-workers` prints a notice that it was renamed `@cloudflare/vitest-plugin`. Left as is on purpose.
- `npm audit` reports advisories (`undici`, `sharp`) that come from dev-only test tooling, not from the deployed Worker.
- No secrets are used in this step, so there is no `.dev.vars.example` yet.
- Anyone with the URL can call these two harmless tools until auth arrives in step 04.

## Reflection

> Draft written by Claude from this step's notes, at my request. Reword it in my own words before submitting.

- **What I learned:** A remote MCP server is just a Worker that answers JSON-RPC at /mcp, and it must keep nothing in memory between requests, so each request gets its own server.
- **What was hard and how I got past it:** Version pins: agents needed exactly one version of the MCP server package, and the test pool rejected a newer compatibility date. Reading the peer dependency errors line by line got me through.
- **What I will learn next on my own:** How the MCP Inspector shows each message, so I can debug a client without guessing.
