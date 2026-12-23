import "server-only"

import {
  fail,
  guarded,
  textValues,
  type ActionState,
  type Result,
} from "@kaperkunde/next-kit"
import { revalidatePath } from "next/cache"
import type { z } from "zod"

import {
  executeAction,
  type Action,
  type ActionCtx,
} from "@/lib/core/contracts/action"
import { readStaleSoon } from "@/lib/core/pulls/read"
import { kickJobs } from "@/lib/core/runner"
import { getDb } from "@/lib/db"
import { sameOrigin } from "@/lib/server/request"
import { currentAdmin, currentOrg } from "@/lib/server/session"

/**
 * The web side of an action. A file in lib/actions exports what formAction and
 * callAction return; registry.test.ts finds them by the action's name.
 */

/** Set on every bound export. */
export type Bound = { actionName: string }

type Out<O extends z.ZodObject> = z.output<O> & object

async function context(): Promise<ActionCtx | null> {
  const admin = await currentAdmin()
  if (!admin) return null
  const org = await currentOrg(admin)
  return { db: getDb(), admin, orgId: org?.id ?? null, now: new Date() }
}

async function perform<I extends z.ZodObject, O extends z.ZodObject>(
  action: Action<I, O>,
  input: unknown,
  values?: Record<string, string>,
): Promise<ActionState<Out<O>>> {
  const state = await guarded<Out<O>>(
    async () => {
      if (!(await sameOrigin())) {
        return fail("FORBIDDEN", "That request came from another site.")
      }
      const ctx = await context()
      if (!ctx) return fail("UNAUTHORIZED", "Sign in again.")
      const result = await executeAction(action, ctx, input)
      if (result.ok && action.kind === "write") {
        revalidatePath("/", "layout")
        // What it left for a job, such as an import, starts now.
        kickJobs(ctx.db)
        // And what it changed on a pull request shows.
        void readStaleSoon(ctx.db)
      }
      return result as Result<Out<O>>
    },
    { values },
  )
  // An answer may have a "status" of its own, an issue's for one, which would
  // hide whether the call worked. Screens ask that of this field.
  return (
    state.status === "error" ? state : { ...state, status: "ok" }
  ) as ActionState<Out<O>>
}

/** For `useActionState`: `(previous, formData)`. */
export function formAction<I extends z.ZodObject, O extends z.ZodObject>(
  action: Action<I, O>,
  mapFormData: (formData: FormData) => unknown,
) {
  const run = async (
    _previous: ActionState<Out<O>>,
    formData: FormData,
  ): Promise<ActionState<Out<O>>> =>
    perform(action, mapFormData(formData), textValues(formData))
  return Object.assign(run, { actionName: action.name } satisfies Bound)
}

/** For buttons and client code: `(input)`. */
export function callAction<I extends z.ZodObject, O extends z.ZodObject>(
  action: Action<I, O>,
) {
  const run = async (input: z.input<I>): Promise<ActionState<Out<O>>> =>
    perform(action, input)
  return Object.assign(run, { actionName: action.name } satisfies Bound)
}

/** For server components: the action's Result, for the current admin and org. */
export async function runQuery<I extends z.ZodObject, O extends z.ZodObject>(
  action: Action<I, O>,
  input: z.input<I>,
): Promise<Result<z.output<O>>> {
  const ctx = await context()
  if (!ctx) return fail("UNAUTHORIZED", "Sign in again.")
  return executeAction(action, ctx, input)
}
