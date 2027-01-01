import type { Result } from "@kaperkunde/next-kit"

/** A coding agent that works one task on one repository and pushes a branch. */

/**
 * `unknown`: its provider cannot tell, for example because it lost sight of the
 * turn. That is neither at work nor over (`fix/lost-turn.ts`).
 */
export type FixerSessionState =
  "working" | "turn_ended" | "blocked" | "gone" | "unknown"

export type FixerStart = {
  /** "owner/name". */
  repo: string
  baseBranch: string
  /** Repositories cloned beside it, to read. The task says read only. */
  readRepos?: string[]
  /** At most `taskChars` characters (`FixerStatus`). No secrets. */
  task: string
  title: string
  environmentId?: string | null
}

/** What a session wants a person to allow, as far as the fixer says. */
export type FixerPermission = {
  id?: string
  tool?: string
  /** The command, or what else it wants to do. */
  wants?: string
  /** Why it was stopped. */
  why?: string
}

/** Everything a session returns is untrusted text. */
export type FixerPoll = {
  state: FixerSessionState
  branch?: string
  /**
   * It names no branch because it cannot tell whether one was pushed: that is
   * not "nothing pushed". `branch`: where the session's push would be, where
   * that is known. Only the forge can say whether it is there.
   */
  unsure?: { branch?: string }
  summary?: string
  blockedOn?: string
  /** Set while it is blocked on a permission. */
  permission?: FixerPermission
  /**
   * The newest thing the session itself wrote: its words whole, and when it
   * wrote them. Of one that works, it is not known to be its last word.
   */
  lastMessage?: { text: string; at?: string }
  /** The account is out of usage until then, as the session's record says. */
  limitedUntil?: string
  /** Out of usage, and the record does not say until when. */
  limited?: boolean
  /** What the session runs on, where the fixer says. */
  model?: string
}

/** The branch it named, or the one to look for. The forge has to have it. */
export const branchToLookFor = (poll: FixerPoll): string | undefined =>
  poll.branch ?? poll.unsure?.branch

/** What the account's plan still allows. */
export type FixerUsage = {
  windows: {
    usedPercent: number
    resetsAt: Date | null
    /** It counts for every model, so for every session. */
    shared: boolean
  }[]
  /** Paid extra usage goes on where the plan stops. */
  extra: boolean
  /** A budget for work that is paid by use, not a plan. */
  budget?: boolean
}

export type FixerStatus = {
  signedIn: boolean
  detail?: string
  /** The provider's name for people. */
  name?: string
  /** Whether an account is signed in there. Left out: yes. */
  signsIn?: boolean
  /** The most repositories to read a session gets there. Left out: any. */
  readRepos?: number
  /** The longest task a session gets there, in characters. Left out: any. */
  taskChars?: number
  /**
   * It can make environments. `repos`: one is bound to the repositories it was
   * made for, at most so many. Null: sessions on any start in it.
   */
  environments?: { repos: number | null }
}

export interface Fixer {
  status(): Promise<Result<FixerStatus>>
  /**
   * Not every fixer can say. NOT_FOUND: this one never shows a limit. Any other
   * failure means nothing.
   */
  usage(): Promise<Result<FixerUsage>>
  /** Begins a sign-in: the person signs in at `url` and is shown a code. */
  loginStart(): Promise<Result<{ url: string; expiresAt: Date }>>
  /** Takes that code. It is a secret: never stored or logged. */
  loginFinish(code: string): Promise<Result>
  /** CONFLICT: a session may be at work all the same. Never start again. */
  start(run: FixerStart): Promise<
    Result<{
      externalId: string
      url: string | null
      /** The one it was started on, where the fixer has a choice. */
      model?: string
      /** Of `readRepos`, the ones over the provider's limit: not cloned. */
      readsLeft?: string[]
    }>
  >
  poll(externalId: string): Promise<Result<FixerPoll>>
  /**
   * Puts a message into a session, as if its owner typed it. A failure does
   * not say the message did not arrive: never send it to that session again.
   * CONFLICT is the one that does: the session takes none while its turn runs,
   * and takes it once that ended.
   */
  send(externalId: string, message: string): Promise<Result>
  /**
   * Says no to what a session wants a person to allow, and tells it how to go
   * on. There is no way to allow it. `id`: which request, where it has one.
   */
  decline(externalId: string, message: string, id?: string): Promise<Result>
  /**
   * Ends a session's turn. `acknowledged` false: nothing says that it ended,
   * and some providers cannot end one, so the session may work on.
   */
  stop(externalId: string): Promise<Result<{ acknowledged?: boolean }>>
  archive(externalId: string): Promise<Result>
  /** Brings an archived session back, where the owner's account allows it. */
  unarchive(externalId: string): Promise<Result>
  /**
   * Makes an environment whose network allows `host` beside what the provider
   * always allows. Only after an admin's yes. One of that name that is there is
   * answered as it is, so after UNAVAILABLE the same can be asked again.
   */
  makeEnvironment(asked: {
    name: string
    host: string
    /** "owner/name", where it is bound to them (`FixerStatus`). */
    repos?: string[]
  }): Promise<Result<{ id: string; note: string }>>
}
