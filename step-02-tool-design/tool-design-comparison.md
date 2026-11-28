# Bad tool vs good tool: `do_note` vs `delete_note`

Both versions do the same job on the server: remove a note from Workers KV. The only difference is how they are described to the model. The bad version is in [`src/bad-tool.ts`](src/bad-tool.ts) (never registered). The good version is `delete_note` in [`src/tools.ts`](src/tools.ts).

The model never reads the code. It sees a tool's name, description, input schema and annotations, and chooses from those alone. So everything below is about what the model can see.

## Side by side

| What the model sees | Bad: `do_note` | Good: `delete_note` |
| --- | --- | --- |
| Name | `do_note`: does what? | `delete_note`: verb and object |
| Description | none | Says what it does, that it cannot be undone, when to use it, and to call `list_notes` first if there is no ID |
| Input | `action: string`, `data: string` (anything goes) | `id` that must match `note_` plus 12 lowercase letters or digits |
| Scope | one tool that reads and deletes, picked by a free-text word | one tool, one job; reading is `get_note` |
| Annotations | none, so the host must assume the worst | `destructiveHint: true`, `idempotentHint: true` |
| Output | `"ok"` or `"error"` | a summary plus `structuredContent` (`{ id, deleted: true }`) |
| When the note is missing | `"ok"` (it silently succeeds) | an error that says it was not found and to call `list_notes` |

## Why the good version gets called correctly more often

1. **The model can pick it.** With a request like "remove the note about Ali's price list", `delete_note` matches the words. `do_note` matches nothing, and with no description the model has to guess that it might delete.
2. **The model fills in the arguments right.** `data: string` could be a note ID, an account name or the text of a note. The model has to guess, and a guess usually fails or deletes the wrong thing. The good schema allows only a real ID, and the description says to get it from `list_notes`. A made-up ID is refused before it reaches the store, with a message that says why.
3. **The action word is a coin toss.** Is it `"delete"`, `"del"`, `"remove"` or `"Delete"`? The bad tool accepts three spellings and answers `"error"` to everything else, with no hint what was wrong. The good tool has no such word to get wrong.
4. **The host can protect the user.** With no annotations, the host cannot tell that `do_note` can delete, so it cannot ask first. `delete_note` is marked destructive, so hosts can show a confirmation. (These are hints, not locks. See prompt 4.)
5. **The model can recover from a failure.** `do_note` answers `"ok"` even when nothing was deleted, so the model tells the user the note is gone when it may never have existed. `"error"` gives it nothing to try next. The good tool says what happened and which tool to call.
6. **One tool, one job.** Mixing reads and deletes means a harmless "look at this note" and a permanent delete share one tool, so a host cannot treat them differently. The Anthropic Directory rejects tools like this.

## What I did not measure

This comparison is reasoning from what the model can see, not test results. Prompt 7 gives you five realistic requests to try on the deployed server in Claude and ChatGPT, which is the way to check the good tools in practice. If you want to see the bad tool fail, register `registerBadTool` in `src/index.ts` for a short test, then remove it again before deploying.
