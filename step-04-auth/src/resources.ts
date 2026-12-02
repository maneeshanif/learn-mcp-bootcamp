import {
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  ResourceTemplate,
  type McpServer,
} from "@modelcontextprotocol/server";
import type { Identity } from "./identity";
import { NOTE_ID_PATTERN, getNote, listNotes } from "./notes-store";

/** Every note lives at note://<id>, for example note://note_k3j9x0a7bq2m. */
const NOTE_URI_PREFIX = "note://";

// resources/list has no cursor of its own in this SDK callback, so one call
// gathers a bounded number of notes. Big lists need paging (a later step).
const MAX_LISTED_NOTES = 100;
const PAGE_SIZE = 50;

/**
 * Registers each saved note as a resource through one resource template.
 *
 * Who controls this: the host app or the user. A tool is chosen by the model;
 * a resource is attached on purpose (for example from an "Add from server"
 * menu), so the user decides which notes become context.
 *
 * Called from the factory on every request, like registerTools.
 */
export function registerResources(server: McpServer, kv: KVNamespace, identity: Identity): void {
  server.registerResource(
    "note",
    new ResourceTemplate(`${NOTE_URI_PREFIX}{id}`, {
      // resources/list: one entry per note, newest first. Only summaries come
      // from KV metadata, so listing never reads each note's full value.
      list: async () => {
        const resources = [];
        let cursor: string | undefined;
        do {
          const page = await listNotes(kv, identity, { limit: PAGE_SIZE, cursor });
          for (const n of page.notes) {
            resources.push({
              uri: `${NOTE_URI_PREFIX}${n.id}`,
              name: n.id,
              title: `${n.account} · ${n.kind} · ${n.createdAt.slice(0, 10)}`,
              description: n.preview,
              mimeType: "text/markdown",
            });
          }
          cursor = page.nextCursor ?? undefined;
        } while (cursor && resources.length < MAX_LISTED_NOTES);
        return { resources: resources.slice(0, MAX_LISTED_NOTES) };
      },
    }),
    {
      title: "Account note",
      description:
        "One saved note about a customer account. The text includes the account, kind and date, then the note body.",
      mimeType: "text/markdown",
    },
    // resources/read: the text of one note. Unlike a tool result there is no
    // structuredContent; the data is the text itself, which is all a client needs.
    async (uri, variables) => {
      const id = String(variables.id ?? "");
      if (!NOTE_ID_PATTERN.test(id)) {
        // -32602 (Invalid params): the URI itself is malformed.
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          `${uri.href} is not a valid note URI. Use note://<id> with an ID from resources/list, for example note://note_k3j9x0a7bq2m.`,
          { uri: uri.href },
        );
      }
      const note = await getNote(kv, identity, id);
      if (!note) {
        // A missing resource must be an error, never an empty contents array.
        throw new ResourceNotFoundError(
          uri.href,
          `Note ${id} was not found. It may have been deleted. List the resources again to see which notes exist.`,
        );
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: `# ${note.account} (${note.kind}, ${note.createdAt})\n\n${note.body}`,
          },
        ],
      };
    },
  );
}
