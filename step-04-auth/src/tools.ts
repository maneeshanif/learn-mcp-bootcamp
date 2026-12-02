import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "./identity";
import {
  NOTE_ID_PATTERN,
  NOTE_KINDS,
  NoteSchema,
  createNote,
  deleteNote,
  getNote,
  listNotes,
} from "./notes-store";

/**
 * An error the model can act on. `isError: true` tells the host the call failed
 * without breaking the connection, and the text says what to do next.
 */
function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

/**
 * Runs a tool's work and turns an unexpected failure (for example Workers KV
 * being briefly unavailable) into a recoverable tool error instead of a throw.
 * The details go to the Worker's logs, not to the model, so no internals leak.
 */
async function safely<T>(action: string, work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    console.error(`notes tool failed while trying to ${action}`, error);
    return toolError(
      `Could not ${action} because the notes store had a temporary problem. ` +
        "Try the same call again in a moment. If it keeps failing, tell the user the notes store is unavailable.",
    );
  }
}

// Shared by get_note and delete_note so both describe the ID the same way.
const noteId = z
  .string()
  .regex(
    NOTE_ID_PATTERN,
    "That is not a valid note ID. A note ID is note_ followed by 12 lowercase letters or digits. " +
      "Call list_notes to find the real ID instead of guessing one.",
  )
  .describe("The note's ID, for example 'note_k3j9x0a7bq2m'. Get it from list_notes or create_note.");

// What list_notes returns for each note: the note without its body, plus a preview.
const NoteSummarySchema = NoteSchema.omit({ body: true }).extend({
  preview: z.string().describe("The first 80 characters of the note text."),
});

/**
 * Registers the Stockroom notes tools on a server. Called from the factory on
 * every request. The KV namespace is passed in because the notes must live in
 * Workers KV, never in this Worker's memory.
 *
 * Descriptions are written for the model: they say what the tool does, when to
 * use it, what comes back and which sibling tool to use instead.
 */
export function registerTools(
  server: McpServer,
  kv: KVNamespace,
  // The signed-in caller, resolved from the verified token. Every note call is
  // scoped to it; no tool takes a user or company as input.
  identity: Identity,
  db: D1Database,
  // Called after a note is created or deleted, so the resource list can be
  // announced as changed (see src/index.ts).
  onNotesChanged: () => void = () => {},
): void {
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List saved account notes, newest first, as short summaries (ID, account, kind, date " +
        "and the first 80 characters of the text). Use it to browse notes, to see what has " +
        "been written about one customer account, or to find a note's ID. It does not return " +
        "full note text: use get_note for that. Returns up to `limit` notes plus a " +
        "`nextCursor`; if `nextCursor` is not null, call again with it to get more, even when " +
        "this page was empty.",
      inputSchema: z.object({
        account: z
          .string()
          .trim()
          .min(1, "account cannot be empty. Omit it to list notes for every account.")
          .max(100, "account must be 100 characters or fewer.")
          .optional()
          .describe(
            "Only list notes for this customer account, for example 'Karachi Foods'. Not case-sensitive. Omit it to list notes for all accounts.",
          ),
        limit: z
          .number()
          .int()
          .min(1, "limit must be at least 1.")
          .max(50, "limit can be at most 50. Ask for 50 and follow nextCursor for more.")
          .default(20)
          .describe("How many notes to scan per page, 1 to 50. Defaults to 20."),
        cursor: z
          .string()
          .max(2000)
          .optional()
          .describe("The `nextCursor` from a previous list_notes call, to get the next page."),
      }),
      outputSchema: z.object({
        notes: z.array(NoteSummarySchema),
        nextCursor: z
          .string()
          .nullable()
          .describe("Pass this as `cursor` to get the next page. Null when there are no more."),
      }),
      // Reads only; touches only this server's own KV store, not the outside world.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ account, limit, cursor }) =>
      safely("list notes", async () => {
        const { notes, nextCursor } = await listNotes(kv, identity, { account, limit, cursor });
        // Some hosts show the model only the text, never structuredContent, so the
        // text must carry the data too: one line per note, then the cursor.
        const lines = notes.map(
          (n) => `- ${n.id} | ${n.account} | ${n.kind} | ${n.createdAt} | ${n.preview}`,
        );
        const footer = nextCursor
          ? `nextCursor: ${nextCursor} (call list_notes again with this as cursor for more)`
          : "No more pages.";
        return {
          content: [
            {
              type: "text",
              text: [`Found ${notes.length} note(s) on this page.`, ...lines, footer].join("\n"),
            },
          ],
          structuredContent: { notes, nextCursor },
        };
      }),
  );

  server.registerTool(
    "get_note",
    {
      title: "Get a note",
      description:
        "Fetch one note in full by its ID: the account, kind, date and complete text. Use it " +
        "when you already have a note ID and need everything in it. If you only have an " +
        "account name or a topic, use list_notes to find the ID first.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: NoteSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) =>
      safely("read the note", async () => {
        const note = await getNote(kv, identity, id);
        if (!note) {
          return toolError(
            `Note ${id} was not found. It may have been deleted, or the ID may be wrong. ` +
              "Call list_notes (optionally with the account name) to see which notes exist.",
          );
        }
        return {
          content: [
            { type: "text", text: `Note ${note.id} | ${note.account} | ${note.kind} | ${note.createdAt}\n${note.body}` },
          ],
          structuredContent: note,
        };
      }),
  );

  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Save a new note about a customer account, for example after a call or meeting. Use it " +
        "when the user asks to remember, record or log something about an account. It always " +
        "creates a new note and never edits an existing one. Returns the new note, including " +
        "its ID.",
      inputSchema: z.object({
        account: z
          .string()
          .trim()
          .min(1, "account is required: say which customer account the note is about, for example 'Karachi Foods'.")
          .max(100, "account must be 100 characters or fewer. Use the customer's short name.")
          .describe("The customer account the note is about, for example 'Karachi Foods'."),
        kind: z
          .enum(NOTE_KINDS, {
            error: `kind must be one of: ${NOTE_KINDS.join(", ")}. Use "other" if none fits.`,
          })
          .default("other")
          .describe(
            "What sort of contact this records: call, meeting, email, follow_up (something to do later) or other.",
          ),
        body: z
          .string()
          .trim()
          .min(1, "body cannot be empty. Write what happened or what to remember.")
          .max(2000, "body must be 2000 characters or fewer. Shorten it, or split it into two notes.")
          .describe("The note text, up to 2000 characters, for example 'Called Ali, wants a price list on Friday.'"),
      }),
      outputSchema: NoteSchema,
      // A write that only adds data. Each call makes a new note, so retrying duplicates it.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ account, kind, body }) =>
      safely("save the note", async () => {
        const note = await createNote(kv, identity, { account, kind, body });
        onNotesChanged();
        return {
          content: [{ type: "text", text: `Saved note ${note.id} | ${note.account} | ${note.kind} | ${note.createdAt}\n${note.body}` }],
          structuredContent: note,
        };
      }),
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one note by its ID. This cannot be undone. Use it only when the " +
        "user clearly asks to delete or remove a specific note. If you only have an account " +
        "name or a topic, use list_notes to find the right ID first, and never guess an ID.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: z.object({ id: z.string(), deleted: z.literal(true) }),
      // Destructive so hosts ask the user first. Idempotent: deleting twice leaves the same end state.
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) =>
      safely("delete the note", async () => {
        const deleted = await deleteNote(kv, identity, id);
        if (!deleted) {
          return toolError(
            `Note ${id} was not found, so there was nothing to delete. It may already have been ` +
              "deleted. Call list_notes to check which notes still exist.",
          );
        }
        onNotesChanged();
        return {
          content: [{ type: "text", text: `Deleted note ${id}.` }],
          structuredContent: { id, deleted: true as const },
        };
      }),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the caller's company with their role (member or admin). Admin only: " +
        "a member gets a 403-style error. Use it when an admin asks who has access.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // The role was looked up in the membership table for THIS request, not read from the token.
      if (identity.role !== "admin") {
        return toolError(
          "403 Forbidden: only company admins can list members. Your role is member. Ask a company admin.",
        );
      }
      return safely("list company members", async () => {
        const { results } = await db
          .prepare(
            `SELECT u.name AS name, u.email AS email, m.role AS role
               FROM member m JOIN user u ON u.id = m.userId
              WHERE m.organizationId = ?1 ORDER BY m.createdAt LIMIT 200`,
          )
          .bind(identity.orgId)
          .all<{ name: string; email: string; role: string }>();
        return {
          content: [
            {
              type: "text" as const,
              text: [`${results.length} member(s):`, ...results.map((m) => `- ${m.name} <${m.email}> (${m.role})`)].join("\n"),
            },
          ],
          structuredContent: { members: results },
        };
      });
    },
  );
}
