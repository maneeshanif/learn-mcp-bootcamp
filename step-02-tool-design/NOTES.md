# Step 02 notes

**Live MCP URL:** https://learn-mcp-step-02.manees7865.workers.dev/mcp

Step 01's server, redesigned as a Stockroom notes toolset stored in Cloudflare Workers KV (binding `NOTES`), with no auth yet. Four tools: `list_notes`, `get_note`, `create_note` and `delete_note`. Screenshots: `claude.png` (Claude listing and fetching a note) and `chatgpt.png` (ChatGPT's confirmation before a delete). More detail is under "Tested in Claude and ChatGPT" below.

## The tools

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | One page of note summaries, newest first. Optional `account` filter (not case-sensitive), `limit` 1 to 50 (default 20) and `cursor` | read-only |
| `get_note` | One full note by ID | read-only |
| `create_note` | Saves a new note: `account`, `kind` (call, meeting, email, follow_up, other) and `body` (up to 2000 characters) | write, not destructive, not idempotent |
| `delete_note` | Permanently deletes one note by ID | destructive, idempotent |

All four set `openWorldHint: false` (they only touch this server's own KV store), have a `title`, and have an `outputSchema`. A note ID must match `note_` plus 12 lowercase letters or digits, so a made-up ID is refused by the schema.

## How it is built

- `src/notes-store.ts` holds the KV code. Keys are `note:<id>`. Each note's summary is also stored as KV metadata, so `list_notes` needs one KV call, not one per note.
- `src/tools.ts` registers the tools. The KV namespace is passed in from `src/index.ts` (`env.NOTES`, read from `cloudflare:workers`).
- Why KV and not memory: Cloudflare runs many copies of the Worker and starts and stops them at will, so a note kept in a variable would exist in one copy only and vanish on restart. KV is shared by every copy. KV is eventually consistent (a change can take up to a minute to reach other regions), which is fine for notes.
- `list_notes` reads one KV page per call, so `limit` is the page size. With an account filter a page can hold fewer notes (or none) while `nextCursor` is still set. The description tells the model to keep following the cursor.
- Every tool returns a text summary **and** `structuredContent`. The text must carry the data too (see below).
- Errors are tool errors (`isError: true`) that say what to do next, for example "Note … was not found. Call list_notes to see which notes exist." Unexpected storage failures are caught, logged and returned as "try again in a moment". The KV-failure path has no test, because it can't be simulated cleanly against local KV.
- `src/bad-tool.ts` is a deliberately bad version of `delete_note` (`do_note`). Nothing imports it, so the model never sees it. `tool-design-comparison.md` explains why the real tool is called correctly more often. That write-up is reasoning, not measured results.

## A bug the Claude test found

My first version put the notes only in `structuredContent` and sent just "Found 2 note(s)" as the text. In Claude the model saw only the text, so `list_notes` returned no IDs and Claude had to fall back on an ID from earlier in the chat. I fixed it by putting one line per note (`id | account | kind | date | preview`) and the next cursor in the text, and added a test. Lesson: structured output is an extra, not a replacement for a useful text answer.

## Tested in Claude and ChatGPT

- **Claude** (claude.ai): in a first run, before the fix above, it picked the right tool for all five prompts (`create_note`, `list_notes` with the account, `list_notes` then `get_note`, `create_note` with kind `follow_up`, and `list_notes` before a delete, asking for confirmation in words). That run was weak evidence: the prompts were pasted with the expected tool named after them, and `list_notes` returned no IDs. After the fix, in plain sentences (`claude.png`), "What notes do we have for Karachi Foods?" called `list_notes` and showed the note with its ID, kind, date and text, and "Show me everything in the note about the price list" fetched it with `get_note` by that ID. Claude also noticed there was 1 Karachi Foods note where earlier checks had found 2 (ChatGPT had deleted one in between) and said so instead of guessing.
- **ChatGPT** (Plugins, custom MCP server): for "Delete the note about the price list" it found the note and showed its own "Permanent deletion" card with a red **Delete note** button, and did not delete anything until confirmed (`chatgpt.png`). Most likely this comes from `delete_note` being marked destructive. I can't prove it from a screenshot. ChatGPT's shared chat hides its tool calls, so I can't show from it which tools it picked for the other prompts.

## Connector icon

`icon.svg` and `icon.png` are the same Stockroom icon as step 01. The SVG also lives in `src/icon.ts`, which is the copy the Worker uses: it is declared in the server info (`icons`, as a data URI) and served at `/icon.svg`. The server title is "Stockroom Step 02". The apps may ignore the server's own icon, in which case upload `icon.png` where they let you set one.

## Run, test and deploy

Run everything from inside `step-02-tool-design/`.

```powershell
npm install
npm run dev          # local Worker at http://127.0.0.1:8787/mcp (simulated local KV)
npm run typecheck    # wrangler types && tsc
npm test             # Vitest in the Workers runtime
npx wrangler kv namespace create NOTES   # once: paste the printed id into wrangler.jsonc
npm run deploy       # publishes https://learn-mcp-step-02.<your-subdomain>.workers.dev
```

The KV namespace id in `wrangler.jsonc` is not a secret. It only names the namespace inside my own Cloudflare account. Anyone cloning this must create their own namespace and replace it.

## Tests

`test/notes.test.ts` (10 tests, in the Workers runtime against a local KV): the four tools are listed and no session ID is returned, the annotations and output schemas are right, a note saved in one request is read in another, the account filter ignores case, the list text contains IDs, delete works once and then reports not found, 20 concurrent creates stay apart, missing notes and invalid input return recoverable tool errors, and `/icon.svg` is served.

## Things to know

- The live store holds a few test notes from trying the tools. Nothing in them is private.
- Anyone with the URL can read, create and delete notes until auth arrives in step 04.
- Version pins and test setup are the same as step 01.
- A delete confirmation step (elicitation) is left for step 16, as planned.

## Reflection

> Draft written by Claude from this step's notes, at my request. Reword it in my own words before submitting.

- **What I learned:** Tool names, descriptions and schemas are prompts for the model, so a clear schema with limits and good errors matters as much as the code behind it.
- **What was hard and how I got past it:** Deciding what a tool should return: rows only in structured content were invisible to some clients, so I put the key facts in the text too.
- **What I will learn next on my own:** How real clients choose between similar tools, by testing the same prompt in Claude and ChatGPT.
