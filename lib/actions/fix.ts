"use server"

import {
  fail,
  guarded,
  type ActionState,
  type Result,
} from "@kaperkunde/next-kit"
import { revalidatePath } from "next/cache"

import * as fix from "@/lib/core/actions/fix"
import { connectFixer, updateFixer } from "@/lib/core/fix/providers"
import { kickJobs } from "@/lib/core/runner"
import { getDb } from "@/lib/db"
import { callAction, formAction } from "@/lib/server/action"
import { sameOrigin } from "@/lib/server/request"
import { currentAdmin } from "@/lib/server/session"

/** Comma or newline separated, as the form's boxes hold lists. */
const lines = (value: FormDataEntryValue | null, separator: RegExp) =>
  String(value ?? "")
    .split(separator)
    .map((entry) => entry.trim())
    .filter(Boolean)

export const updateFixSetupAction = formAction(fix.updateFixSetup, (form) => ({
  repoId: String(form.get("repoId") ?? ""),
  enabled: form.get("enabled") === "on",
  strategy: String(form.get("strategy") ?? "pr"),
  baseBranch: String(form.get("baseBranch") ?? ""),
  targetBranch: String(form.get("targetBranch") ?? "").trim() || null,
  // What the form does not show for a strategy stays as it is.
  rulesChooseDelivery:
    form.get("strategy") === "branch_only"
      ? undefined
      : form.get("rulesChooseDelivery") === "on",
  redGreen: form.get("redGreen") === "on",
  onlyReproduced: form.get("onlyReproduced") === "on",
  requiredChecks: form.has("requiredChecks")
    ? lines(form.get("requiredChecks"), /[,\n]/)
    : undefined,
  checkMinutes: form.has("checkMinutes")
    ? Number(form.get("checkMinutes"))
    : undefined,
  protectedPaths: lines(form.get("protectedPaths"), /\n/),
  mergeWorkflows: form.get("mergeWorkflows") === "on",
  judgeWorkflows: form.get("judgeWorkflows") === "on",
  environmentId: String(form.get("environmentId") ?? "").trim() || null,
  providerEnvironments: Object.fromEntries(
    [...form]
      .filter(([name]) => name.startsWith("environmentAt:"))
      .map(([name, value]) => [
        name.slice("environmentAt:".length),
        String(value).trim() || null,
      ]),
  ),
  // A form sends line ends as two characters; the limit counts one.
  instructions: form.has("instructions")
    ? String(form.get("instructions")).replace(/\r\n/g, "\n")
    : undefined,
  parallelFixes: form.has("parallelFixes")
    ? Number(form.get("parallelFixes"))
    : undefined,
  batching: form.has("batchMax") ? form.get("batching") === "on" : undefined,
  batchMax: form.has("batchMax") ? Number(form.get("batchMax")) : undefined,
  slowChecks: form.has("slowChecks")
    ? lines(form.get("slowChecks"), /[,\n]/)
    : undefined,
  companions: form.has("companions")
    ? lines(form.get("companions"), /[,\n]/)
    : undefined,
}))

export const getGeneralInstructionsAction = callAction(
  fix.getGeneralInstructions,
)
export const updateGeneralInstructionsAction = callAction(
  fix.updateGeneralInstructions,
)
export const suggestCheckLimitAction = callAction(fix.suggestLimit)
export const tryBatchingAction = callAction(fix.startBatchTrial)
export const getFixSetupAction = callAction(fix.getFixSetup)
export const listFixRunsAction = callAction(fix.listFixRuns)
export const getFixRunAction = callAction(fix.getFixRun)
export const stopFixRunAction = callAction(fix.stopRun)
export const startWaitingFixRunAction = callAction(fix.startWaiting)
export const goOnWithoutPermissionAction = callAction(fix.goOnWithoutPermission)
export const retryFixRunAction = callAction(fix.retryRun)
export const reproduceIssueAction = callAction(fix.reproduceBug)
export const getFixerStatusAction = callAction(fix.getFixerStatus)
export const setFixerPauseAction = callAction(fix.setFixerPause)
export const startFixerLoginAction = callAction(fix.startLogin)
export const finishFixerLoginAction = callAction(fix.finishLogin)
export const updateFixerProviderAction = callAction(fix.updateProvider)
export const setFixerChoiceAction = callAction(fix.setChoice)
export const disconnectFixerProviderAction = callAction(fix.disconnectProvider)
export const fileFixerFindingAction = callAction(fix.fileFixerFinding)
export const getKaidoProblemAppAction = callAction(fix.getKaidoProblemApp)
export const setKaidoProblemAppAction = callAction(fix.setKaidoProblemApp)

/**
 * What gives a session provider more is for a signed-in admin's browser alone.
 * These are left out of the action registry on purpose, so MCP has no such
 * tool. Providers are the install's, so no organization is needed.
 */
const byPerson = async <T extends object>(
  run: () => Promise<Result<T>>,
): Promise<ActionState<T>> =>
  guarded<T>(async () => {
    if (!(await sameOrigin())) {
      return fail("FORBIDDEN", "That request came from another site.")
    }
    if (!(await currentAdmin())) return fail("UNAUTHORIZED", "Sign in again.")
    const result = await run()
    if (result.ok) {
      revalidatePath("/", "layout")
      // A run that waited for a provider starts now.
      kickJobs(getDb())
    }
    return result
  })

export async function connectFixerProviderAction(input: {
  url: string
  token: string
}) {
  return byPerson<{ id: string; name: string }>(async () => {
    const url = String(input.url).trim()
    const token = String(input.token).trim()
    if (!token) return fail("INVALID", "Enter the token.", { field: "token" })
    if (url.length > 500 || token.length > 4000) {
      return fail("INVALID", "That is too long.")
    }
    return connectFixer(getDb(), { url, token }, new Date())
  })
}

/** Lets it have private work, or be used although it shows no limit. */
export async function allowFixerProviderAction(input: {
  provider: string
  allow: "privateRepos" | "uncapped"
}) {
  return byPerson<{ provider: string }>(() =>
    updateFixer(
      getDb(),
      String(input.provider),
      input.allow === "uncapped" ? { uncapped: true } : { privateRepos: true },
    ),
  )
}
