/**
 * npm run evals  (step 17)
 *
 * Part 1, CHOICE ONLY: read the tool definitions from your STAGING server's tools/list, send each of the 30 prompts in
 * evals/prompts.json to the Claude API with those definitions, and check which tool and arguments the model CHOOSES. Nothing
 * runs: the model only says what it would call.
 * Part 2, READ-ONLY RUN: attach your staging server through the Claude API's MCP connector for the read-only prompts only, so the
 * tools really run (and return no widgets). Write tools are not offered, so no prompt can change data. Check widgets by hand.
 *
 * It needs, in .dev.vars (git-ignored): ANTHROPIC_API_KEY, STAGING_MCP_URL (the /mcp address of your deployed step) and
 * STAGING_MCP_TOKEN (an access token for a TEST person in a TEST company). It costs a little per run. It writes a results table to
 * evals/results-<date>.md and a list of tools the model confuses, which you review by hand: this script never changes a tool.
 */
import { readFileSync, writeFileSync } from "node:fs";

type Prompt = { id: number; prompt: string; expected_tool: string; expected_args: Record<string, unknown>; expected_widget: string | null; read_only: boolean };
type ToolDef = { name: string; description?: string; inputSchema: unknown; _meta?: { ui?: { resourceUri?: string } } };

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Add it to .dev.vars (see .dev.vars.example).`);
  return value;
};
const KEY = need("ANTHROPIC_API_KEY");
const MCP_URL = need("STAGING_MCP_URL");
const MCP_TOKEN = need("STAGING_MCP_TOKEN");
const MODEL = process.env.EVAL_MODEL ?? "claude-sonnet-5-5";
const API = "https://api.anthropic.com/v1/messages";
// Step 19: `--prompts evals/dashboard-prompts.json` runs another prompt set (default: evals/prompts.json).
const promptsFile = process.argv.includes("--prompts") ? process.argv[process.argv.indexOf("--prompts") + 1]! : "evals/prompts.json";
const setName = promptsFile.replace(/^.*\//, "").replace(/\.json$/, "");
const prompts = (JSON.parse(readFileSync(promptsFile, "utf8")) as { prompts: Prompt[] }).prompts;

async function listTools(): Promise<ToolDef[]> {
  const response = await fetch(MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${MCP_TOKEN}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  if (!response.ok) throw new Error(`tools/list failed: HTTP ${response.status}. Is STAGING_MCP_TOKEN current?`);
  const text = await response.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const body = JSON.parse(line ? line.slice(5).trim() : text) as { result?: { tools: ToolDef[] } };
  if (!body.result) throw new Error("tools/list returned no result.");
  return body.result.tools;
}

async function claude(body: Record<string, unknown>, beta?: string): Promise<{ content: { type: string; name?: string; input?: Record<string, unknown>; text?: string }[] }> {
  const response = await fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": KEY, "anthropic-version": "2023-06-01", ...(beta ? { "anthropic-beta": beta } : {}) },
    body: JSON.stringify({ model: MODEL, max_tokens: 1024, ...body }),
  });
  if (!response.ok) throw new Error(`Claude API ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return response.json() as never;
}

/** Every expected argument must be present with the same value (case-insensitive for text). Extra arguments are fine. */
function argsMatch(expected: Record<string, unknown>, actual: Record<string, unknown> | undefined): boolean {
  return Object.entries(expected).every(([k, v]) => {
    const got = actual?.[k];
    return typeof v === "string" && typeof got === "string" ? got.toLowerCase().includes(v.toLowerCase()) : JSON.stringify(got) === JSON.stringify(v);
  });
}

const tools = await listTools();
console.log(`Read ${tools.length} tools from ${new URL(MCP_URL).host}. Model: ${MODEL}`);
const rows: { id: number; prompt: string; expected: string; chosen: string; ok: boolean; argsOk: boolean; widget: string; widgetOk: boolean }[] = [];
// The screen a tool opens, read from its definition (step 19): the model never picks a widget, it picks the TOOL that carries it.
const widgetOf = (toolName: string): string => tools.find((x) => x.name === toolName)?._meta?.ui?.resourceUri?.match(/\/([a-z-]+)-v\d+\.html$/)?.[1] ?? "none";

// ---- Part 1: choice only -----------------------------------------------------------------------------------------
for (const p of prompts) {
  const reply = await claude({
    tools: tools.map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema })),
    tool_choice: { type: "auto" },
    messages: [{ role: "user", content: p.prompt }],
  });
  const call = reply.content.find((c) => c.type === "tool_use");
  const chosen = call?.name ?? "(no tool)";
  rows.push({ id: p.id, prompt: p.prompt, expected: p.expected_tool, chosen, ok: chosen === p.expected_tool, argsOk: chosen === p.expected_tool && argsMatch(p.expected_args, call?.input), widget: widgetOf(chosen), widgetOk: widgetOf(chosen) === (p.expected_widget ?? "none") });
  process.stdout.write(rows[rows.length - 1]!.ok ? "." : "x");
}
console.log();

// ---- Part 2: a short read-only run through the MCP connector --------------------------------------------------------------
const readOnly = prompts.filter((p) => p.read_only).slice(0, 8);
const readOnlyTools = new Set(prompts.filter((p) => p.read_only).map((p) => p.expected_tool));
const runResults: { id: number; prompt: string; ran: string[]; answered: boolean }[] = [];
for (const p of readOnly) {
  try {
    const reply = await claude(
      {
        mcp_servers: [{ type: "url", url: MCP_URL, name: "stockroom", authorization_token: MCP_TOKEN }],
        // Only read-only tools are switched on, so a prompt can never write anything.
        tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom", default_config: { enabled: false }, configs: Object.fromEntries([...readOnlyTools].map((t) => [t, { enabled: true }])) }],
        messages: [{ role: "user", content: p.prompt }],
      },
      "mcp-client-2025-11-20",
    );
    runResults.push({ id: p.id, prompt: p.prompt, ran: reply.content.filter((c) => c.type === "mcp_tool_use").map((c) => c.name ?? "?"), answered: reply.content.some((c) => c.type === "text" && !!c.text) });
  } catch (error) {
    runResults.push({ id: p.id, prompt: p.prompt, ran: [`ERROR: ${error instanceof Error ? error.message.slice(0, 120) : "failed"}`], answered: false });
  }
}

// ---- The results table, and the tools the model confuses ---------------------------------------------------------------
const confusions = new Map<string, number>();
for (const r of rows.filter((r) => !r.ok)) confusions.set(`${r.expected} -> ${r.chosen}`, (confusions.get(`${r.expected} -> ${r.chosen}`) ?? 0) + 1);
const passed = rows.filter((r) => r.ok).length;
const argsPassed = rows.filter((r) => r.argsOk).length;
const widgetPassed = rows.filter((r) => r.widgetOk).length;
const md = [
  `# Eval results ${new Date().toISOString().slice(0, 10)} (${MODEL})`,
  "",
  `Choice-only: **${passed}/${rows.length}** right tool, **${argsPassed}/${rows.length}** right tool and arguments, **${widgetPassed}/${rows.length}** right screen (widget) for the tool chosen.`,
  "",
  "| # | Prompt | Expected | Chosen | Tool | Args | Screen |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  ...rows.map((r) => `| ${r.id} | ${r.prompt.replaceAll("|", "/")} | ${r.expected} | ${r.chosen} | ${r.ok ? "pass" : "FAIL"} | ${r.argsOk ? "pass" : r.ok ? "FAIL" : "-"} | ${r.widgetOk ? "pass" : `FAIL (${r.widget})`} |`),
  "",
  "## Tools the model confuses (expected -> chosen)",
  "",
  ...(confusions.size ? [...confusions].sort((a, b) => b[1] - a[1]).map(([k, n]) => `- ${k} (${n}x)`) : ["- none"]),
  "",
  "## Read-only run through the MCP connector",
  "",
  "| # | Prompt | Tools that ran | Answered |",
  "| --- | --- | --- | --- |",
  ...runResults.map((r) => `| ${r.id} | ${r.prompt.replaceAll("|", "/")} | ${r.ran.join(", ") || "(none)"} | ${r.answered ? "yes" : "no"} |`),
  "",
  "Review the confusions by hand: tools that overlap, names that read alike, descriptions that do not say when NOT to use the tool. Decide each change yourself.",
].join("\n");
const file = `evals/results-${setName === "prompts" ? "" : `${setName}-`}${new Date().toISOString().slice(0, 10)}.md`;
writeFileSync(file, md);
console.log(`${passed}/${rows.length} right tool, ${argsPassed}/${rows.length} right tool and arguments. Results: ${file}`);

// ---- The release gate (step 18) -----------------------------------------------------------------------------------------------
// CI runs this before the production approval. It fails (exit 1) when the right-tool rate is below EVAL_MIN_PASS_RATE (default 0.9),
// or falls more than EVAL_MAX_DROP (default 0.05) below the last accepted result in evals/baseline.json. A run that could not
// call the model at all also fails: "no result" must never look like "pass".
const rate = rows.length ? passed / rows.length : 0;
const minRate = Number(process.env.EVAL_MIN_PASS_RATE ?? "0.9");
const maxDrop = Number(process.env.EVAL_MAX_DROP ?? "0.05");
let baselineRate: number | null = null;
try {
  baselineRate = (JSON.parse(readFileSync("evals/baseline.json", "utf8")) as { rate: number }).rate;
} catch {
  // No baseline yet: only the minimum applies. Create evals/baseline.json after a run you have accepted.
}
const problems: string[] = [];
if (rows.length === 0) problems.push("no prompts were run");
if (rate < minRate) problems.push(`pass rate ${rate.toFixed(2)} is below the minimum ${minRate}`);
if (baselineRate !== null && rate < baselineRate - maxDrop) problems.push(`pass rate ${rate.toFixed(2)} dropped more than ${maxDrop} below the baseline ${baselineRate}`);
if (process.argv.includes("--gate")) {
  if (problems.length) {
    console.error(`EVAL GATE FAILED: ${problems.join("; ")}`);
    process.exit(1);
  }
  console.log(`Eval gate passed: ${rate.toFixed(2)} (minimum ${minRate}${baselineRate !== null ? `, baseline ${baselineRate}` : ", no baseline"}).`);
}
