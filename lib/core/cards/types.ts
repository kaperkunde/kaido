import type { Decision } from "@/lib/core/contracts/verdict"
import type { Owner, StateView } from "@/lib/core/state/types"
import type { WhyYou } from "@/lib/core/contracts/why-you"
import type { Severity } from "@/lib/generated/prisma/enums"

/**
 * The one card of an issue or a pull request, as every screen shows it: what
 * it is, one question where there is one, and one row of buttons. All words in
 * it are plain text, as many come from reports, sessions and the forge.
 */

export type PullRef = { repoId: string; number: number }

/** What a button does. Each is one action of the registry. */
export type Act =
  | {
      do: "approve"
      number: number
      recommendation: string | null
      /** Fixing is off in the suggested repository: turned on first. */
      enableRepoId?: string
      acceptPublic?: true
      delivery?: "pr" | "merge_dev"
      /** Such changes start without a person from now on. */
      allowAhead?: true
    }
  /**
   * A change that stayed on its run is filed. An issue that asked for nothing
   * else is closed. `enableRepoId`: fixing is turned on there first.
   */
  | { do: "file"; findingId: string; enableRepoId?: string }
  | { do: "decide"; number: number; decision: Decision; notes?: string }
  /** An answer that waits until fixing is on again. */
  | { do: "say"; number: number; text: string }
  | { do: "triage"; number: number }
  | { do: "reopen"; number: number }
  | { do: "hold"; number: number }
  | { do: "resume"; number: number }
  | { do: "app"; number: number; app: string }
  | { do: "move"; number: number; repoId: string; acceptPublic?: true }
  | { do: "without"; runId: string }
  | { do: "stop"; runId: string; pull: boolean }
  /** Again, at the session provider a person chose. */
  | { do: "retry"; runId: string; provider: string }
  | { do: "tool"; callId: string; always: boolean }
  | { do: "decline"; callId: string }
  | { do: "access"; ids: string[] }
  | { do: "no_access"; ids: string[] }
  | {
      do: "merge"
      pull: PullRef & { head: string; base: string }
      fix: boolean
      fixFirst: boolean
      acceptNoChecks: boolean
      acceptMissing: string[]
      acceptHold?: string
    }
  | { do: "opinion"; pull: PullRef }
  /** To the fixer with all that was said, where no merge is asked for. */
  | { do: "fix_pull"; pull: PullRef }
  | { do: "close_pull"; pull: PullRef & { head: string }; anyway: boolean }
  | { do: "hold_pull"; pull: PullRef }
  | { do: "resume_pull"; pull: PullRef }
  | { do: "recheck"; repoId: string }
  | { do: "resume_fixer" }
  /** A page of Kaido, or checked to be https. */
  | { do: "open"; url: string }

/** What is asked once more before it happens. */
export type Confirm = {
  text: string
  yes: string
  /** As it is sent. */ whole?: string
}

export type Choice = {
  label: string
  act: Act
  confirm?: Confirm
  /** The number of an issue goes with it, for a duplicate. */
  number?: { label: string; value: number | null }
}

export const GROUP = [
  "merge",
  "triage",
  "fix",
  "close",
  "hold",
  "resume",
  "reopen",
  "run",
] as const
export type ButtonKind = "answer" | (typeof GROUP)[number]

export type CardButton = { kind: ButtonKind; label: string } & (
  | { act: Act; confirm?: Confirm; choose?: undefined }
  /** A small dialog with a button for each. */
  | { choose: { title: string; options: Choice[] }; act?: undefined }
)

export type Badge =
  | { severity: Severity }
  | { kind: "bug" | "feature" | "question" | "other" | "update" }

/** Where a comment goes besides Kaido. */
export type Copy = { forge: string; public: boolean }

export type CardView = {
  of: "issue" | "pull" | "fixer" | "main"
  key: string
  /** "Shop #12" or "Shop PR 40". The repository, for a main branch. */
  name: string
  href: string
  badge: Badge | null
  title: string
  state: StateView
  summary: string
  /** When it goes on by itself, on the reader's own clock. */
  until?: { words: string; at: string } | null
  /** Where a person can get on what it waits for: that one asks. */
  link?: { words: string; label: string; href: string } | null
  /** Words the question is about, all of them, and where they would go. */
  quote?: { label: string; text: string } | null
  question: string | null
  /** Why Kaido asks that and does not go on by itself. */
  whyYou?: WhyYou | null
  /** What is sent after a yes, all of it. It may be a session's: untrusted. */
  sends?: string | null
  /** To the question, the recommended one first. */
  answers: CardButton[]
  /** The others, in their fixed order. */
  actions: CardButton[]
  /** Chat and Comment: with whom, and where a comment goes. */
  talk: Talk | null
}

export type Talk = {
  owner: Owner
  /** On a pull request, the chat is its issue's where that one is open. */
  about: { number: number } | { pull: PullRef }
  copy: Copy | null
  /** Comment and send has somebody who goes on with it. */
  sends: boolean
}
