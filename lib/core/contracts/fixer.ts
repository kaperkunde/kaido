import type { Result } from "@kaperkunde/next-kit"

/** A coding agent that works one task on one repository and pushes a branch. */

export const FIXER_TASK_MAX = 20_000

export type FixerSessionState = "working" | "turn_ended" | "blocked" | "gone"

export type FixerStart = {
  /** "owner/name". */
  repo: string
  baseBranch: string
  /** At most FIXER_TASK_MAX characters. No secrets. */
  task: string
  title: string
  environmentId?: string | null
}

/** Everything a session returns is untrusted text. */
export type FixerPoll = {
  state: FixerSessionState
  branch?: string
  summary?: string
  blockedOn?: string
}

export interface Fixer {
  status(): Promise<Result<{ signedIn: boolean; detail?: string }>>
  /** Begins a sign-in: the person signs in at `url` and is shown a code. */
  loginStart(): Promise<Result<{ url: string; expiresAt: Date }>>
  /** Takes that code. It is a secret: never stored or logged. */
  loginFinish(code: string): Promise<Result>
  start(
    run: FixerStart,
  ): Promise<Result<{ externalId: string; url: string | null }>>
  poll(externalId: string): Promise<Result<FixerPoll>>
  stop(externalId: string): Promise<Result>
  archive(externalId: string): Promise<Result>
}
