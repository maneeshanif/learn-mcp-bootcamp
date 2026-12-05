import { acceptedContent, createRequestStateCodec, inputRequired, inputResponse, CLIENT_CAPABILITIES_META_KEY, type CallToolResult, type InputRequiredResult, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Tenant } from "./tenant";

/** How long a confirmation stays valid. A person types one word, so five minutes is plenty. */
export const CONFIRMATION_TTL_SECONDS = 300;

/**
 * What is sealed INSIDE a confirmation (requestState / confirmation_token). The client holds this value and can read it
 * (it is signed, not encrypted), so it holds no secret: only who, which tool and a fingerprint of the arguments.
 */
export type ConfirmState = { tool: string; org: string; user: string; args: string };

/**
 * The codec that seals and checks confirmations (MCP SDK v2's createRequestStateCodec: HMAC-SHA256, expiry, constant-time check).
 * The codec binds only what we give it in `bind`, so here is EXACTLY what goes in:
 *
 *     bind = <the JSON-RPC method> NUL <verified company id> NUL <verified user id>
 *
 * - the method stops a state minted for tools/call being replayed against resources/read or prompts/get;
 * - the company and user come from the VERIFIED token (the Tenant the /mcp route resolved), never from tool input, so a
 *   confirmation minted for one person is rejected for anyone else, including a user of another company;
 * - the tool name and a hash of the arguments travel in the payload (ConfirmState) and are compared by confirm() below, so a
 *   confirmation for "remove alice" cannot be replayed to "remove bob" or to another tool.
 * The expiry is inside the codec. The key is a Wrangler secret (REQUEST_STATE_KEY), at least 32 characters.
 */
export function confirmationCodec(key: string, tenant: Pick<Tenant, "orgId" | "userId">) {
  return createRequestStateCodec<ConfirmState>({
    key,
    ttlSeconds: CONFIRMATION_TTL_SECONDS,
    bind: (ctx) => `${ctx.mcpReq.method}\u0000${tenant.orgId}\u0000${tenant.userId}`,
  });
}
export type ConfirmationCodec = ReturnType<typeof confirmationCodec>;

/** A fingerprint of the arguments (sorted keys), so a confirmation only fits the exact call it was minted for. */
export async function argsFingerprint(tool: string, args: Record<string, unknown>): Promise<string> {
  const sorted = JSON.stringify(Object.fromEntries(Object.entries(args).sort(([a], [b]) => a.localeCompare(b))));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${tool}\u0000${sorted}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Does the client say it can show a form (elicitation)? When we cannot tell, we use the two-call fallback, which works everywhere. */
export function supportsElicitation(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const caps = envelope?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: unknown } | undefined;
  return !!caps?.elicitation;
}

type ToolErrorResult = { isError: true; content: { type: "text"; text: string }[] };
const AnswerSchema = z.object({ typed: z.string().max(200) });

/** The two extra, optional arguments of a tool that needs confirming (the two-call fallback). */
export const confirmationFields = {
  confirmation_token: z.string().max(2000).optional().describe("Only for the second call: the confirmation_token the first call returned."),
  confirm_word: z.string().max(200).optional().describe("Only for the second call: the word or text the USER typed to confirm. Never fill this in yourself."),
};

export type ConfirmSpec<A> = {
  tool: string;
  /** Says exactly what will happen, for the person to read before confirming. */
  summary: (args: A) => string;
  /** What the person must type (the order number, or the word the tool names). Compared exactly, ignoring surrounding spaces. */
  word: (args: A) => string;
  /** Checked BEFORE any confirmation is asked (for example "admins only"), so a person who may not do it is never asked to confirm it. */
  precheck?: (args: A) => unknown | Promise<unknown>;
};

/**
 * Wraps the handler of a destructive tool so it only runs after the person confirmed (step 16, instruction 4).
 *
 *   1. First call: nothing changes. A client that can show a form gets input_required with an elicitation that says exactly what
 *      will happen and asks for the word; any other client gets a normal result with a sealed confirmation_token.
 *   2. Second call (the retry with the answer, or the call with confirmation_token and confirm_word): the sealed state is
 *      verified (signature, expiry, company, user, method), it must be for THIS tool and THESE arguments, and the typed word
 *      must match. Only then does the real handler run.
 * Anything missing, changed, expired, or from another user is refused, and the refusal says nothing was changed.
 */
export function requireConfirmation<A extends Record<string, unknown>>(
  deps: { codec: ConfirmationCodec; identity: Pick<Tenant, "orgId" | "userId">; toolError: (text: string) => ToolErrorResult },
  spec: ConfirmSpec<A>,
  handler: (args: A, ctx: ServerContext) => unknown | Promise<unknown>,
) {
  // The tool's own handler returns a normal tool result; the only other thing this wrapper returns is the input_required result.
  type Result = CallToolResult | InputRequiredResult;
  const { codec, identity, toolError } = deps;
  return async (input: A & { confirmation_token?: string; confirm_word?: string }, ctx: ServerContext): Promise<Result> => {
    const { confirmation_token, confirm_word, ...rest } = input;
    const args = rest as unknown as A;
    const denied = await spec.precheck?.(args);
    if (denied) return denied as Result;
    const fingerprint = await argsFingerprint(spec.tool, rest);
    const word = spec.word(args).trim();
    const matches = (s: ConfirmState) => s.tool === spec.tool && s.org === identity.orgId && s.user === identity.userId && s.args === fingerprint;
    const refuse = (why: string) => toolError(`${why} Nothing was changed.`);

    // Round 2 through elicitation: the SDK already verified requestState with our codec before this handler ran.
    const sealed = ctx.mcpReq.requestState<ConfirmState>();
    if (sealed) {
      if (!matches(sealed)) return refuse("This confirmation was not made for this request.");
      const view = inputResponse(ctx.mcpReq.inputResponses, "confirm");
      if (view.kind === "elicit" && view.action !== "accept") return refuse("You chose not to continue.");
      const answer = acceptedContent(ctx.mcpReq.inputResponses, "confirm", AnswerSchema);
      if (!answer || answer.typed.trim() !== word) return refuse(`The text you typed did not match "${word}".`);
      return (await handler(args, ctx)) as Result;
    }

    // Round 2 through the fallback: a token from the first call, and the word the person typed.
    if (confirmation_token) {
      let state: ConfirmState;
      try {
        state = await codec.verify(confirmation_token, ctx);
      } catch {
        return refuse("The confirmation is invalid, expired, or belongs to someone else. Ask again to get a new one.");
      }
      if (!matches(state)) return refuse("This confirmation was not made for this request.");
      if ((confirm_word ?? "").trim() !== word) return refuse(`The text typed did not match "${word}". Ask the user to type it.`);
      return (await handler(args, ctx)) as Result;
    }

    // Round 1: ask. The state binds this person, this tool and these exact arguments.
    const token = await codec.mint({ tool: spec.tool, org: identity.orgId, user: identity.userId, args: fingerprint }, ctx);
    const summary = spec.summary(args);
    if (supportsElicitation(ctx)) {
      return inputRequired({
        requestState: token,
        inputRequests: {
          confirm: inputRequired.elicit({
            message: `${summary}\nTo confirm, type: ${word}`,
            requestedSchema: z.object({ typed: z.string().max(200).describe(`Type exactly: ${word}`) }),
          }),
        },
      });
    }
    return {
      content: [
        {
          type: "text" as const,
          text:
            `${summary}\nNOTHING HAS BEEN CHANGED YET. Show this to the user and ask them to type "${word}" to confirm. Then call ${spec.tool} again with the same ` +
            `arguments plus confirmation_token="${token}" and confirm_word set to exactly what the user typed. The token fits only these exact arguments, only this user, and only for ${CONFIRMATION_TTL_SECONDS / 60} minutes.`,
        },
      ],
      structuredContent: { confirmation_required: true, confirm_word_hint: word, confirmation_token: token },
    };
  };
}
