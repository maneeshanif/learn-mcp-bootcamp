import { useState } from "react";
import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";

/**
 * What every widget needs from the host, in one hook (standard MCP Apps APIs only, nothing client-specific):
 *  - `data`: the tool's structuredContent, parsed by the widget (null until the result arrives);
 *  - `input`: the arguments the model passed to the tool (so a widget can repeat the same filters);
 *  - `failure`: the text of the error when the tool call itself failed;
 *  - `app`: the connection back to the host, used to call tools (`app.callServerTool`).
 * The handlers are set BEFORE the connection opens, so a result that arrives immediately is not lost.
 * useHostStyles copies the host's colours, fonts and light or dark theme onto the page.
 */
export function useWidget<T>(name: string, parse: (structured: unknown) => T | null) {
  const [data, setData] = useState<T | null>(null);
  const [input, setInput] = useState<Record<string, unknown>>({});
  const [failure, setFailure] = useState<string | null>(null);

  const { app, isConnected, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    onAppCreated: (created: App) => {
      created.ontoolinput = (params) => setInput((params.arguments ?? {}) as Record<string, unknown>);
      created.ontoolresult = (result) => {
        if (result.isError) {
          const first = result.content?.find((c) => c.type === "text");
          setFailure(first && "text" in first ? first.text : "The tool reported an error.");
          return;
        }
        // A tool that needs the person to confirm first (step 16 pattern) returns no data yet: say so instead of loading forever.
        const asked = result.structuredContent as { confirmation_required?: boolean; confirm_word_hint?: string } | undefined;
        if (asked?.confirmation_required) {
          setFailure(`Nothing has been done yet. Confirm in the chat by typing "${asked.confirm_word_hint ?? "yes"}".`);
          return;
        }
        setFailure(null);
        setData(parse(result.structuredContent));
      };
    },
  });
  useHostStyles(app);

  return { app, isConnected, connectError: error, data, setData, input, failure };
}

/** The text of a failed or successful tool call made from the widget, for showing the user. */
export function textOfResult(result: { content?: { type: string; text?: string }[] }): string {
  const first = result.content?.find((c) => c.type === "text");
  return first?.text ?? "";
}

/** Rupees, the way the rest of the server writes them. */
export const rupees = (n: number) => `Rs ${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

/** "2026-12-03" -> "3 Dec 2026". Parsed by hand, so no time zone can move the day. */
export function fmtDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(m[3])} ${months[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

/** 52,300 -> "52K": short enough to sit above a bar. */
export const compact = (n: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
