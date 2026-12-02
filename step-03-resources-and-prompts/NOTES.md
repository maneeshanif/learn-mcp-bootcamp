# Step 03 notes

**Live MCP URL:** https://learn-mcp-step-03.manees7865.workers.dev/mcp

Step 02's notes server, now also publishing each note as a resource (`note://{id}`) and offering one prompt, `summarize_notes`. The four notes tools are unchanged, so the same data is reachable three ways.

## Why MCP prompts are rarely used today

A prompt is a message template that a person picks from a menu and fills in. It works, and it is still in the spec, but it is a narrow tool:

- **It only works if the app draws the menu.** The server can offer a prompt, but the host app decides whether and how to show it. A client that never builds the menu (or hides it somewhere hard to find) makes the prompt invisible, and the server cannot tell. I have to check how Claude and ChatGPT show it before relying on it.
- **A person has to find it and choose it, every time.** The model never picks a prompt. If the user doesn't know it exists, it never runs.
- **It carries no data and does no work.** The handler only builds a message. In `summarize_notes` the text has to tell the model to call `list_notes` and `get_note`, because the prompt cannot read a note itself.
- **Arguments are strings only,** so `tag` has to be parsed inside the handler.
- **It is one fixed text.** It cannot hold a longer procedure with files, scripts or branches, and it cannot be loaded only when it is needed.

The step README says the same: prompts are still part of the spec, but few servers use them, and MCP's maintainers say they have mostly fallen out of use. I haven't verified that claim myself, so treat it as the bootcamp's position, not my measurement.

## How a skill served over MCP (step 10) differs

I haven't built this yet. This is what the bootcamp says it will be, from the step README and lesson 20.11, and I will correct it in step 10 if the build shows otherwise.

| | MCP prompt | Skill served over MCP |
| --- | --- | --- |
| **Who picks it** | The **user**, from a menu or slash command | The **model**, which sees the skill's name and short description and decides it fits the task |
| **When it loads** | When the user picks it, as one message into the chat | When the model needs it: the model reads the skill with `resources/read` on a `skill://` URI, so only what is needed enters the context |
| **What it holds** | One message template | A procedure, which can include longer instructions and supporting files |
| **How it travels** | Needs a prompt menu in the host app | Rides on resources, which hosts already support for attaching data |

Why a skill should work better across clients: a skill is built on resources, the primitive that is already in use for widgets (`ui://`) and for attaching data, so it does not depend on each host drawing a prompt menu. Whether Claude and ChatGPT both load `skill://` resources today is something to check in step 10. The Skills over MCP extension is still rolling out, so the step will note its support status.

## What I built

- `src/resources.ts`: the resource template `note://{id}` (markdown). `resources/list` returns up to 100 notes, newest first, from KV metadata only. `resources/read` returns the account, kind, date and note text. A malformed or missing ID returns error `-32602`, not an empty result.
- `src/prompts.ts`: `summarize_notes`, with an optional `tag` argument. Notes have an account and a kind but no tag field, so `tag` is matched against both. Its message tells the model to use `list_notes` (following `nextCursor`), then `get_note` or the `note://` resource for the text, to put follow-ups first, and not to invent or change notes.
- `src/tools.ts` and `src/index.ts`: after `create_note` or `delete_note` succeeds, `handler.notify.resourcesChanged()` announces the list change.

## Why the list-changed notification only sometimes arrives

The server keeps no sessions, so it has nowhere to push a message unless a client holds a `subscriptions/listen` request open. `handler.notify` publishes to an in-memory bus inside one running copy of the Worker, so it reaches only listeners on that same copy. Cloudflare runs many copies, so a note created on one copy won't notify a client listening on another. That is fine here: the notification is only a hint, clients re-list whenever they need the list, and nothing is lost if a hint is missed. Notifying every copy reliably would need shared state, such as a Durable Object (step 11).

## Tool, resource or prompt? A review of every feature

The test is who should decide to use it: the **model** (tool), the **app or user** attaching data (resource), or the **user** starting a task (prompt). Side effects and parameters the model chooses point to a tool.

| Feature | Primitive | Why | Move it? |
| --- | --- | --- | --- |
| Find notes by account, with paging (`list_notes`) | **Tool** | The model chooses the account and cursor from the conversation, and needs the IDs in the answer. It works in every client. | No |
| Read one note by ID (`get_note`) | **Tool**, also a resource | The model needs to fetch a note it found by itself, and a tool works even where a client never shows resources. The resource gives the same text for a person who attaches a note on purpose. | No. Keep both: it is the same data reachable two ways. |
| Browse and attach a note (`note://{id}`) | **Resource** | It is read-only data with a fixed address, and the user or app picks it. Nothing is computed from parameters the model chose. | No |
| Save a note (`create_note`) | **Tool** | It has a side effect, and the model decides the account, kind and text. A resource is read-only and a prompt cannot do work. | No |
| Delete a note (`delete_note`) | **Tool** | Same reason, and it is destructive, so the `destructiveHint` annotation lets the host ask first (ChatGPT did in step 02). | No |
| Summarize my notes (`summarize_notes`) | **Prompt** for now | A person asks for it repeatedly, and the only content is instructions. It reads no data of its own. | **Yes, in step 10.** It is a procedure, so it should become a skill the model loads when a user asks for a summary, instead of a menu item that has to be found. Keep the prompt only if a client shows it well. |
| Announce that the note list changed (`resourcesChanged`) | **Notification** (not a primitive) | It tells a client to re-list. It is a hint, not data, and it only reaches listeners on the same Worker copy. | No |
| Connector icon (`/icon.svg`) | **Neither** | Plain static file, not part of the MCP protocol. | No |

Things I considered and rejected:

- **Make `list_notes` a resource.** The result depends on parameters the model chooses (account, limit, cursor), and `resources/list` here has no paging. Keep it a tool. The resource list is a second, simpler view of the same data, capped at 100 notes.
- **Drop `get_note` because the resource exists.** Claude and ChatGPT may not show resources the way Inspector does, and I have not verified how each does, so the tool stays as the path that always works.
- **Make `create_note` or `delete_note` prompts.** A prompt cannot change data.

What to watch for later: when step 4 adds per-user data, the resource list and reads must be limited to the caller's own notes, the same as the tools.

## Tested with the MCP Inspector

Run with `npx @modelcontextprotocol/inspector`, transport **Streamable HTTP**, against the live URL above. The Inspector labels its messages "LEGACY" because it connects with the older handshake, which this server supports.

- **Resources tab:** `note://…` for a Karachi Foods follow-up note was listed as "Karachi Foods · follow_up · 2026-11-28", the template "Account note" (`note://{id}`) was listed, and reading it returned the markdown text of the note (`text/markdown`).
- **Prompts tab:** `summarize_notes` ("Summarize my notes") was listed. Run with `tag` = `Karachi Foods`, it returned one user message that names `list_notes`, `nextCursor`, `get_note` and the `note://<id>` resource, filters to that account or kind, groups by account and puts follow-ups first.

Screenshots (taken 2026-12-03 against the live URL, with the address bar cropped out because it holds the Inspector's session token): `inspector-resources.png` (the two notes, the `Account note` template, and `note://note_a5klttkdtpoe` read as markdown) and `inspector-prompts.png` (`prompts/get summarize_notes` with `tag` = Karachi Foods).

If a client does not show resources or prompts, run these two Inspector checks. If the Inspector shows them and the client does not, the server is fine and that client hasn't shown the feature.

## Tested in Claude and ChatGPT

Both connectors point at the live URL above and are named **Stockroom Step 03** in each client (the name comes from the server's `title`).

- **Claude (claude.ai):** the connector was enabled in a new chat. I asked for the summary the `summarize_notes` prompt describes. Claude called the connector's `list_notes` and `get_note` tools and returned the "Open follow-ups" section first, then notes by account (Karachi Foods, two follow-up notes). Screenshot: `claude.png`. I did **not** test the attach-a-note-as-a-resource picker or the prompt menu by hand in claude.ai, so I cannot say how Claude shows them. Inspector is the check for that.
- **ChatGPT (Plugins, custom MCP server):** I started a chat with the plugin and pasted the same text as a normal message. ChatGPT called the tools and returned the same summary. Screenshot: `chatgpt.png`. ChatGPT showed no resource picker or prompt menu in what I tried, so for ChatGPT the prompt text has to be pasted and the tools do the work.

So in both clients the data was reachable through the tools. Resource attachment and the prompt menu were not exercised in the client UIs.

## Limits to remember

- The resource list stops at 100 notes (this SDK's list callback has no cursor).
- Step 03 has its own KV namespace (`NOTES_STEP_03`, bound as `NOTES`), so its notes are separate from step 02's. Anyone cloning this must create their own namespace and replace the id in `wrangler.jsonc`.
- No auth yet, so every client sees every note (step 4 fixes this).

## Tests

After the upstream merge (2026-12-03) the test plugin moved from the renamed `@cloudflare/vitest-pool-workers` to `@cloudflare/vitest-plugin` 1.10.2, as AGENTS.md now says; still 19 of 19 passing.

`test/notes.test.ts` has 19 tests in the Workers runtime: the 10 from step 02, five for resources (listing, reading, delete removes it from the list, error `-32602` for missing and malformed IDs, the template list) and four for the prompt (listed with an optional `tag`, the message names the tools and resources, a tag narrows it, and an over-long tag is rejected).

## Submission checklist

- [x] Fork synced, code in `step-03-resources-and-prompts/`, no secrets committed
- [x] Deployed to my Cloudflare account, `/mcp` URL works (live URL at the top)
- [x] Works in claude.ai (tools path)
- [x] Works in ChatGPT (custom MCP server, tools path)
- [x] `claude.png` and `chatgpt.png` committed (they show the summary run through the tools, not a note attached as a resource or the prompt menu)
- [x] NOTES.md starts with the live `/mcp` URL
- [x] Tagged `step-03-done`
- [ ] Submitted through the form

## Reflection

- **What I learned:** tools, resources and prompts are chosen by different parties (the model, the app or user, and the user), so each feature should use the primitive that matches who should decide to use it.
- **What was hard and how I got past it:** the list-changed notification only reaches clients holding a `subscriptions/listen` stream on the same Worker copy, which I worked through by reading why a stateless handler has nowhere else to push; and neither Claude nor ChatGPT showed a resource picker or prompt menu in what I tried, so the MCP Inspector was how I checked them.
- **What I will learn next on my own:** how the Skills over MCP extension (step 10) replaces prompts, and how to watch the notification arrive with two curl commands against `npm run dev` (the updated README suggests this; I have not done it yet).
