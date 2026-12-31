import type { EmailParagraph } from "@kaperkunde/mail"

import type {
  Channel,
  FixRun,
  Issue,
  IssueKind,
  NotificationKind,
  Report,
  Severity,
  Verdict,
} from "@/lib/generated/prisma/client"

import type { VerdictInput } from "./verdict"

/**
 * Argument and return types of the functions one area calls in another. The
 * functions themselves are listed in ARCHITECTURE.md.
 */

export type IngestInput = {
  appId: string
  channel: Channel
  /** Untrusted. The caller has already capped its length. */
  text: string
  reporter: {
    /** The app's stable id for them. Derived from email, login or IP if empty. */
    externalId?: string | null
    email?: string | null
    /** API: the app vouches for the address. */
    emailTrusted?: boolean
    /** They clicked the confirmation link, or an admin gave the address. */
    emailConfirmed?: boolean
    forgeLogin?: string | null
  }
  /** A repository account, as a signed delivery or a read of the forge told. */
  author?: {
    id?: string
    login: string
    association?: string
    viaApp?: string
    /** A signed "opened" delivery whose sender is the author. */
    vouched: boolean
    /** When a vouched forge issue was opened. */
    openedAt?: Date
    /** First seen as a signed edit by somebody else. */
    editedByOther?: boolean
  }
  /**
   * API: the key that may vouch, where its app says the reporter is trusted.
   * Only a new report becomes trusted; a reply is let in, no more.
   */
  vouchedKeyId?: string
  /**
   * channel "admin": who asks for it, and through which door. Left out when an
   * admin passes on somebody else's report, which is not trusted for that.
   */
  admin?: { id: string; name: string; throughMcp: boolean }
  /** Not an admin's own request: how the issue's activity says where it came from. */
  filedBy?: string
  /**
   * A new report gets an issue of its own that stays with the team: never on
   * the forge or the portal, and nobody else's report joins it.
   */
  confidential?: boolean
  /** A reply to this issue (its number in the app's organization). */
  issueNumber?: number | null
  metadata?: Record<string, string | number | boolean | null>
  /** Log files. Untrusted; the caller has capped their number and size. */
  logs?: { name: string; text: string }[]
  ipHash?: string | null
  /** API: the sender's name for this one report. Sent again, it is a no-op. */
  sendKey?: string | null
  /** A forge inlet: `ref` makes a second delivery a no-op. */
  forge?: {
    repoId: string
    ref: string
    issueNumber: number
    url: string
  }
  /** A shared repository's issue whose app nobody has chosen: `appId` holds it. */
  appUndecided?: { suggestedAppId: string | null; reason: string }
  /** As above, and the reviewer has yet to choose: a job does that. */
  appRouting?: boolean
  /** Portal: keep the report off any issue until the address is confirmed. */
  holdForConfirmation?: boolean
  /** Portal: sent without a key. A blocked reporter's is held, not refused. */
  keyless?: boolean
  now?: Date
}

export type IngestOutcome =
  "new" | "merged" | "maybe_duplicate" | "reply" | "held" | "already_received"

export type IngestResult = {
  report: Report
  /** Null only when the outcome is "held". */
  issue: Issue | null
  outcome: IngestOutcome
}

export type NotifyInput = {
  issueId: string
  kind: NotificationKind
  /** Plain text for the watcher. Never another reporter's words. */
  body: string
  verdictId?: string | null
  /** Only these watchers (by reporter). All of them when left out. */
  reporterIds?: string[]
}

export type Decider = { userId: string; name: string }

export type ApplyDecisionInput = {
  issueId: string
  decision: VerdictInput
  source: "ai" | "human"
  /** The admin, for a human verdict. */
  by?: Decider | null
  reviewRunId?: string | null
  now?: Date
  /** What a review rated the issue. Left out: no review rated it. */
  triage?: Triage
}

/** What kind of issue it is and, for a bug, how bad. */
export type Triage = {
  kind: IssueKind | null
  severity: Severity | null
  /** A bug that a failing test can prove. */
  testable?: boolean
}

export type AppliedDecision = { verdict: Verdict }

export type QueueFixInput = {
  issueId: string
  repoId: string
  verdictId?: string | null
  /** The verdict counts on trust: fail rather than run without it. */
  mustBeTrusted?: boolean
  /** The review this comes from, which the issue may not show yet. */
  triage?: Triage
  /** Only reproduce: no fix follows. */
  reproduceOnly?: boolean
  /** The person who decided it, by name. */
  by?: string
  /**
   * The run that waits, failed or was stopped goes on, with its branch and its
   * pull request. A person said fix, or what they waited for is over.
   */
  goOn?: boolean
  /**
   * Tried again: the session provider that the person named, and those that
   * failed at the run before (`lib/core/fix/elsewhere.ts`).
   */
  again?: { provider: string | null; last: string[] }
}

export type QueuedFix = { fixRun: FixRun }

/** One line of a list in a mail. All of it is one link. */
export type MailRow = {
  text: string
  /** Smaller, under it. */
  detail?: string
  url: string
}

/** Text, never markup, like the rest of a mail. */
export type MailSection =
  | { heading: string }
  /** Numbers beside each other, each a link. */
  | { title?: string; figures: { label: string; value: number; url: string }[] }
  | { title?: string; rows: MailRow[] }

export type MailMessage = {
  to: string
  subject: string
  heading: string
  /** Plain text, or text with bold runs in it. */
  paragraphs: EmailParagraph[]
  /** Lists and numbers with links, after the paragraphs. */
  sections?: MailSection[]
  /** What an inbox shows after the subject. The first paragraph when unset. */
  preheader?: string
  /** Someone else's words, drawn as a quote. */
  quote?: string[]
  cta?: { text: string; url: string }
  /** Links of this message alone, such as the way to stop this kind of mail. */
  links?: { label: string; url: string }[]
  /** Why this address gets the mail. */
  reason: string
}
