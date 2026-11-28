# Step 00: Readiness check notes

Checked on 2026-11-28 on my Windows 11 PC, in my local clone of my fork (`maneeshanif/learn-mcp-bootcamp`).

## Tool versions

| Tool | Version | OK? |
| --- | --- | --- |
| Node.js | v24.13.0 | Yes (24 or later) |
| npm | 11.6.2 | Yes |
| Git | 2.53.0.windows.1 | Yes |
| Wrangler (`npx wrangler`) | 4.169.0 | Yes |
| GitHub CLI (`gh`, extra) | 2.103.3 | Yes |

## Bootcamp skills

All three vendored skills (`.claude/skills/`) are available in this thread:

- `build-mcp-server`: the entry point for building an MCP server: deployment model, tool design, auth and references.
- `build-mcp-app`: building MCP Apps widgets (interactive UI in the chat), the iframe sandbox and payload budgets.
- `build-mcpb`: packaging a local MCP server as an MCP bundle; rarely needed here, since the bootcamp builds remote servers.

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Done by me with git commands in the terminal (no GitHub Desktop): read the diff, commit, tag `step-00-done`, push | |
| 2. The terminal | Yes: all four tools print a version; `$env:STOCKROOM_ENV = "dev"` echoes `dev`, and a new terminal window prints nothing because the variable lives only in that shell session | |
| 3. Reading TypeScript | Passed, after reviewing the answers with Claude and the README. `quantity: 2.5` returns `{ ok: false, message: "sku and a positive whole quantity are required" }`, because `int()` fails validation before any request. `await` waits for the promise `fetch` returns. A 404 returns `{ ok: false, message: "Stock service answered 404" }`, because `res.ok` is false outside 200 to 299. | README section 3 answers; I should still read 13.1, 14.4, 14.8 if I want the reasoning |
| 4. HTTP, JSON and APIs | Yes: `curl.exe -i` on the repo gave `HTTP/1.1 200 OK`, `Content-Type: application/json; charset=utf-8`, `"default_branch": "main"`; a missing repo would give `404` | |
| 5. SQL basics | Passed, after reviewing the answer with Claude and the README. One row: `Karachi Foods | 500`. `WHERE` drops order 12 (total 50) before grouping, so Lahore Traders disappears; 300 + 200 = 500. `orders.customer_id` is a foreign key to the primary key `customers.id`. | README section 5 answer; 19.2 and 19.3 if I want the reasoning |
| 6. Keeping secrets safe | Passed, after reviewing the answers with Claude and the README. `.gitignore` lines 11 to 13 ignore `.dev.vars` and `.dev.vars.*` but keep `.dev.vars.example`. `NEON_URL` comes from `.dev.vars` locally and from `wrangler secret put NEON_URL` in production. After pushing a real key, rotate it first (make a new one, revoke the old); deleting the commit is not enough. | README section 6 answers |
| 7. Working with Claude in a Claude project | Yes: project has my local folder and fork, instructions say never commit or push, and Claude ran checks without committing | |
