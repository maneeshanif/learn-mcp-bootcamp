import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { deleteNote, getNote } from "./notes-store";

/**
 * DELIBERATELY BAD. Do not register this in src/index.ts or src/tools.ts.
 *
 * It is a badly designed version of delete_note, kept only so you can compare
 * it with the real one (see tool-design-comparison.md). Nothing imports this
 * file, so the model never sees it.
 *
 * What is wrong with it, on purpose:
 *  - the name says nothing ("do_note")
 *  - there is no description, so the model has only the name to go on
 *  - one tool does reads AND deletes, chosen by a free-text "action"
 *  - the schema accepts anything (no ID pattern, no enum, no limits)
 *  - there are no annotations, so a host must assume the worst
 *  - the answer is a bare "ok" or "error", so the model cannot recover
 */
export function registerBadTool(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "do_note",
    {
      inputSchema: z.object({
        action: z.string(),
        data: z.string(),
      }),
    },
    async ({ action, data }) => {
      if (action === "get") {
        const note = await getNote(kv, data);
        return { content: [{ type: "text", text: note ? JSON.stringify(note) : "error" }] };
      }
      if (action === "del" || action === "delete" || action === "remove") {
        await deleteNote(kv, data);
        return { content: [{ type: "text", text: "ok" }] };
      }
      return { content: [{ type: "text", text: "error" }] };
    },
  );
}
