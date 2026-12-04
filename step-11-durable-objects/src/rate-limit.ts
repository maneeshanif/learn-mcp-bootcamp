import { tenantObjectName, type Tenant } from "./tenant";
import type { UserState } from "./user-state";

/**
 * The caller's own UserState object. The name is built from the VERIFIED company and user (src/tenant.ts), so no tool
 * argument can ever pick another user's object, and the same user ID in two companies gets two different objects.
 */
export function userStateFor(env: Pick<Env, "USER_STATE">, tenant: Pick<Tenant, "orgId" | "userId">) {
  const name = tenantObjectName(tenant);
  return { name, stub: env.USER_STATE.get(env.USER_STATE.idFromName(name)) as DurableObjectStub<UserState> };
}

type ToolErrorResult = { isError: true; content: { type: "text"; text: string }[] };

/** Called at the start of every write tool. Returns null when the call may go ahead, or a recoverable error. */
export type Limiter = (tool: string) => Promise<ToolErrorResult | null>;

export function limiterFor(state: ReturnType<typeof userStateFor>, toolError: (text: string) => ToolErrorResult): Limiter {
  return async (tool) => {
    const decision = await state.stub.hit(state.name);
    if (decision.allowed) return null;
    return toolError(
      `Rate limit: you have made too many changes in the last minute (the limit is 20 write calls per minute per user, and ${tool} counts as one). ` +
        `Nothing was saved. Wait about ${decision.retryAfterSeconds} second(s), then try the same call again. Do not retry before that.`,
    );
  };
}
