import { fail, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import type { Db } from "@/lib/db"

/**
 * One admin action, written once and served twice: as a server action
 * (lib/server/action.ts) and as an MCP tool (lib/core/mcp.ts).
 */

export type ActionAdmin = { id: string; email: string; name: string }

export type ActionCtx = {
  db: Db
  admin: ActionAdmin
  /** The current organization; null when none is chosen. See requireOrg. */
  orgId: string | null
  now: Date
  /** Set when an agent asks, not a person in a browser. */
  door?: "mcp"
  /** Which agent or access token that is, see lib/core/mcp-client.ts. */
  clientId?: string
}

export type ActionSpec<I extends z.ZodObject, O extends z.ZodObject> = {
  /** snake_case; also the MCP tool name. */
  name: string
  title: string
  /** Starts "Use this when…". */
  description: string
  kind: "read" | "write"
  /** A write that overwrites, removes or sends something. */
  destructive?: boolean
  idempotent?: boolean
  /** Reaches outside the install (mail, forge, a webhook). */
  openWorld?: boolean
  /** Every property carries `.describe()`. `organization` is taken. */
  input: I
  /** The success value, without `ok`. Dates as ISO strings. */
  output: O
  run(ctx: ActionCtx, input: z.output<I>): Promise<Result<z.output<O>>>
}

export type Action<
  I extends z.ZodObject = z.ZodObject,
  O extends z.ZodObject = z.ZodObject,
> = ActionSpec<I, O>

/** What a list of actions holds. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyAction = Action<any, any>

type KeyOf<T> = T extends unknown ? keyof T : never
type At<T, K> = T extends unknown ? (K extends keyof T ? T[K] : never) : never
type Item<T> = T extends readonly (infer I)[] ? I : never

/** The keys of `Got`, at any depth, that `Want` has no place for. */
type Extra<Got, Want> = Got extends readonly (infer I)[]
  ? Extra<I, Item<Want>>
  : Got extends object
    ? {
        [K in keyof Got & string]: K extends KeyOf<Extract<Want, object>>
          ? Extra<Got[K], At<Extract<Want, object>, K>>
          : K
      }[keyof Got & string]
    : never

/**
 * TypeScript lets an object have more keys than its type says, and an answer
 * over MCP may not: `run` therefore may not return a key `output` does not
 * name. The error lists the keys.
 */
export function defineAction<
  I extends z.ZodObject,
  O extends z.ZodObject,
  R extends Result<z.output<O>>,
>(
  spec: Omit<ActionSpec<I, O>, "run"> & {
    run(ctx: ActionCtx, input: z.output<I>): Promise<R>
  } & ([Extra<Extract<R, { ok: true }>, z.output<O> & { ok: true }>] extends [
      never,
    ]
      ? unknown
      : {
          notInOutput: Extra<
            Extract<R, { ok: true }>,
            z.output<O> & { ok: true }
          >
        }),
): Action<I, O> {
  if (!/^[a-z][a-z0-9_]*$/.test(spec.name)) {
    throw new Error(`Action ${spec.name}: the name is not snake_case`)
  }
  if ("organization" in spec.input.shape) {
    throw new Error(`Action ${spec.name}: "organization" is a reserved input`)
  }
  return spec
}

/** For an action that works inside one organization. */
export async function requireOrg(
  ctx: ActionCtx,
): Promise<Result<{ orgId: string }>> {
  if (ctx.orgId) return { ok: true, orgId: ctx.orgId }
  const count = await ctx.db.organization.count()
  return count === 0
    ? fail("NOT_FOUND", "Create an organization first.")
    : fail("INVALID", "Say which organization.", { field: "organization" })
}

/** Checks the input, then runs. */
export async function executeAction<
  I extends z.ZodObject,
  O extends z.ZodObject,
>(
  action: Action<I, O>,
  ctx: ActionCtx,
  input: unknown,
): Promise<Result<z.output<O>>> {
  const parsed = action.input.safeParse(input ?? {})
  if (!parsed.success) {
    const [issue] = parsed.error.issues
    const field = issue?.path.map(String).join(".")
    return fail("INVALID", issue?.message ?? "That is not valid.", {
      ...(field ? { field } : {}),
    })
  }
  return action.run(ctx, parsed.data)
}
