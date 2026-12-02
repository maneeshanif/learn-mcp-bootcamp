import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NOTE_KINDS } from "./notes-store";

/**
 * Registers the one prompt this server offers: summarize_notes.
 *
 * Who controls this: the USER. A host shows it in a menu (often a slash
 * command), the user picks it and fills in the argument, and the resulting
 * message lands in the chat. Unlike a tool, the model never decides to use it,
 * and unlike a resource, it carries no data: it only builds a message.
 *
 * Prompt arguments are strings only, and the handler does no work, so this
 * prompt cannot read notes itself. Its text tells the model which tools and
 * resources to use.
 */
export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description:
        "Ask for a short summary of the saved account notes, with open follow-ups first. " +
        "Optionally limit it to one customer account or one kind of note.",
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .max(100, "tag must be 100 characters or fewer.")
          .optional()
          .describe(
            `Optional. A customer account name (for example "Karachi Foods") or a note kind (${NOTE_KINDS.join(", ")}). Leave it empty to summarize every note.`,
          ),
      }),
    },
    ({ tag }) => {
      const wanted = tag?.trim();
      // A note has an account and a kind but no separate tag field, so the
      // tag is matched against both and the model is told which is which.
      const scope = wanted
        ? `Only include notes whose account is "${wanted}" or whose kind is "${wanted}" ` +
          `(the kinds are ${NOTE_KINDS.join(", ")}). Use the list_notes tool's account filter for an account name, ` +
          "and filter by kind yourself from the list."
        : "Include every account.";

      const text = [
        "Summarize my saved Stockroom account notes.",
        "",
        scope,
        "",
        "How to do it:",
        "1. Call the list_notes tool to find the notes. Keep following nextCursor until it is null, because a page can be empty while more pages remain.",
        "2. Read the full text of each note you need with the get_note tool, or from its note://<id> resource if I have attached it. Do not guess note contents from the preview.",
        "3. Write a short summary grouped by customer account, newest note first inside each group.",
        "4. Put anything of kind follow_up, and any promise to do something later, in a section called \"Open follow-ups\" at the top.",
        "",
        "If there are no matching notes, say so plainly. Do not invent notes, accounts or dates, and do not create, change or delete any notes.",
      ].join("\n");

      return {
        description: wanted
          ? `Summary of the notes matching "${wanted}"`
          : "Summary of all saved notes",
        messages: [{ role: "user" as const, content: { type: "text" as const, text } }],
      };
    },
  );
}
