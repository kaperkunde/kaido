import type { Act } from "./types"

/** Which registry action a button is, and with what: the same on every door. */
export type ActCall = { action: string; input: Record<string, unknown> }

/** Null: only a person's browser may do it, so no action of the registry does. */
export function callOf(act: Act): ActCall | null {
  switch (act.do) {
    case "file":
      return {
        action: "file_fixer_finding",
        input: {
          findingId: act.findingId,
          ...(act.enableRepoId ? { enableRepoId: act.enableRepoId } : {}),
        },
      }
    case "approve": {
      const { number, recommendation, delivery, allowAhead } = act
      return {
        action: "approve_review",
        input: {
          number,
          ...(act.enableRepoId ? { enableRepoId: act.enableRepoId } : {}),
          ...(act.acceptPublic ? { acceptPublic: true } : {}),
          ...(recommendation ? { recommendation } : {}),
          ...(delivery ? { delivery } : {}),
          ...(allowAhead ? { allowAhead } : {}),
        },
      }
    }
    case "decide": {
      const { number, decision, notes } = act
      return {
        action: "set_verdict",
        input: { number, decision, ...(notes ? { notes } : {}) },
      }
    }
    case "say":
      return {
        action: "add_fixer_comment",
        input: { number: act.number, text: act.text },
      }
    case "triage":
      return { action: "review_issue", input: { number: act.number } }
    case "reopen":
      return { action: "reopen_issue", input: { number: act.number } }
    case "hold":
      return {
        action: "set_verdict",
        input: { number: act.number, decision: { kind: "hold" } },
      }
    case "resume":
      return { action: "resume_issue", input: { number: act.number } }
    case "app":
      return {
        action: "set_issue_app",
        input: { number: act.number, app: act.app },
      }
    case "move":
      return {
        action: "move_issue",
        input: {
          number: act.number,
          repoId: act.repoId,
          ...(act.acceptPublic ? { acceptPublic: true } : {}),
        },
      }
    case "without":
      return { action: "go_on_without_permission", input: { runId: act.runId } }
    case "stop":
      return {
        action: act.pull ? "stop_pull_run" : "stop_fix_run",
        input: { runId: act.runId },
      }
    case "retry":
      return {
        action: "retry_fix_run",
        input: { runId: act.runId, provider: act.provider },
      }
    case "decline":
      return { action: "decline_tool_call", input: { callId: act.callId } }
    case "no_access":
      return { action: "decline_access", input: { ids: act.ids } }
    case "merge": {
      const { do: _, pull, ...rest } = act
      return { action: "merge_pull_request", input: { ...pull, ...rest } }
    }
    case "opinion":
      return { action: "request_pull_opinion", input: { ...act.pull } }
    case "fix_pull":
      return { action: "fix_pull_request", input: { ...act.pull } }
    case "close_pull":
      return {
        action: "close_pull_request",
        input: { ...act.pull, anyway: act.anyway },
      }
    case "hold_pull":
      return { action: "hold_pull_request", input: { ...act.pull } }
    case "resume_pull":
      return { action: "resume_pull_request", input: { ...act.pull } }
    case "resume_fixer":
      return { action: "set_fixer_pause", input: { paused: false } }
    default:
      return null
  }
}
