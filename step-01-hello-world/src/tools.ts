import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Registers the step 01 tools on a server. Called from the factory on every
 * request, so the registrations are rebuilt each time and never shared.
 *
 * Descriptions are written for the model: they say what the tool does, when to
 * use it and what comes back, because the model reads them to choose a tool.
 */
export function registerTools(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a friendly greeting for a person. Use it when the user asks to greet, " +
        "welcome or say hello to someone by name. Takes the person's name and returns " +
        "one greeting sentence.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The name of the person to greet, for example 'Amina'."),
      }),
      // Read-only: it computes a string and changes nothing anywhere.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time. Use it when the user asks what time or date it is, " +
        "optionally in a given place. Takes an optional IANA timezone name such as " +
        "'Asia/Karachi' or 'America/New_York' (defaults to UTC) and returns the local " +
        "time as text plus an ISO 8601 UTC timestamp.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe(
            "IANA timezone name, for example 'Europe/London'. Omit it to get UTC.",
          ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      const now = new Date();

      let local: string;
      try {
        local = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // An unknown zone makes Intl throw a RangeError. Return a recoverable
        // error the model can read and retry from, instead of crashing.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown timezone "${zone}". Use an IANA name such as "UTC", "Asia/Karachi" or "America/New_York".`,
            },
          ],
        };
      }

      return {
        content: [{ type: "text", text: `It is ${local} (${zone}).` }],
        structuredContent: { timezone: zone, local, utc: now.toISOString() },
      };
    },
  );
}
