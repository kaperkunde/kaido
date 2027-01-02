import type { Result } from "@kaperkunde/next-kit"

/** One forge connection's API. GitHub first; Forgejo implements the same. */

/** "owner/name". */
export type RepoName = string

export type ForgeIssue = {
  number: number
  title: string
  body: string
  state: "open" | "closed"
  url: string
  author: string
  /** The author's numeric id, which unlike the login never changes hands. */
  authorId?: string
  authorAssociation?: string
  /** The GitHub App that posted it for the author. */
  viaApp?: string
  isBot: boolean
  labels: string[]
  createdAt: Date
  updatedAt: Date
}

export type ForgeComment = {
  id: string
  body: string
  author: string
  authorId?: string
  authorAssociation?: string
  viaApp?: string
  isBot: boolean
  createdAt: Date
}

export type ForgePullRequest = {
  number: number
  url: string
  state: "open" | "closed"
  merged: boolean
  head: string
  base: string
}

/** Where the code has a text. Untrusted. */
export type ForgePlace = { path: string; lines: string }

/** One pull request as it is now. */
export type ForgePullRequestState = {
  state: "open" | "closed"
  merged: boolean
  /** Left out where the forge does not say. */
  mergedAt?: Date
  /** The commit it became on its base. Left out as above. */
  mergeCommit?: string
  draft: boolean
  title: string
  /** Its description. Untrusted. */
  body?: string
  author: string
  head: string
  headSha: string
  base: string
  ownBranch: boolean
  /** False: conflicts. Null while the forge has not worked it out. */
  mergeable: boolean | null
  /** Branch protection says no: a required review or check is missing. */
  blocked: boolean
  createdAt: Date
  /** The last push is no newer than this. */
  updatedAt?: Date
}

/** An open pull request, as a forge lists it. Its words are untrusted. */
export type ForgeOpenPullRequest = {
  number: number
  title: string
  author: string
  isBot: boolean
  draft: boolean
  /** A draft's description. Left out for others, and where it was not read. */
  body?: string
  /** The branch it goes into. */
  base: string
  head: string
  /** The head branch is in this repository, not in a fork. */
  ownBranch: boolean
  /** The head commit, and whether a person's account wrote it (not a bot's). */
  headSha: string
  headByPerson: boolean
  labels: string[]
  /**
   * "held": only a bot's own waiting time is not over, and nothing runs.
   * "cancelled": none failed, but some were cancelled before they were done.
   * "unknown": the forge would not say.
   */
  checks:
    "passed" | "failed" | "running" | "held" | "cancelled" | "none" | "unknown"
  /** The names of the checks that are not finished, and of those that failed. */
  pending?: string[]
  failed?: string[]
  /** Those that were cancelled. One can have run into its own time limit. */
  cancelled?: string[]
  /** The names of all of them. Left out where they are not all known. */
  ran?: string[]
  /** What the forge says about reviews, and whether its rules let it merge. */
  review?: "changes" | "required" | null
  rules?: "blocked" | "behind" | null
  /** Null while the forge has not worked it out. */
  conflicts: boolean | null
  createdAt: Date
}

export type ForgeCheckRun = {
  name: string
  state: "pending" | "passed" | "failed"
  /** Pending, and not started: it waits for a machine to run it. */
  queued?: boolean
  /** Passed only in that nothing ran. */
  skipped?: boolean
  /** It ended only in that it was cancelled. */
  cancelled?: boolean
  /**
   * Pending, and cancelled by something else than its own time limit, with or
   * without a machine. That says nothing about the change, and it does not run
   * again by itself.
   */
  stopped?: boolean
  /** When a machine took it. Not there where the forge does not say. */
  startedAt?: Date
  finishedAt?: Date
  url: string | null
  /**
   * What `describeFailure` takes, for this one check: its suite's id, or its
   * own. Without one it cannot be asked for.
   */
  suiteId?: string | null
}

/**
 * Who made a commit. `verified`: the forge checked the committer's signature,
 * so the names are not only claimed. The message is untrusted.
 */
export type ForgeCommit = {
  sha: string
  author: string | null
  committer: string | null
  verified: boolean
  unsigned?: boolean
  message: string
  /** When it was committed. Left out where the forge does not say. */
  at?: Date
}

export type ForgeFileChange = {
  path: string
  patch: string | null
  /** Where a renamed file was. */
  from?: string
}

/** A file before and after a change. Null: not there. Untrusted. */
export type ForgeFileText = {
  path: string
  before: string | null
  after: string | null
  /** False: one of the two is there, but could not be read whole as text. */
  complete: boolean
}

/** One branch, as a forge lists it. Its words are untrusted. */
export type ForgeBranch = {
  name: string
  sha: string
  headline: string
  committedAt: Date
  /** It has or had a pull request, or its last commit is in one. */
  inPull: boolean
}

/** What speaks against deleting a branch, and the commit it is at. */
export type ForgeBranchUse = {
  sha: string
  isDefault: boolean
  isProtected: boolean
  /** An open pull request comes from it or goes into it. */
  openPull: boolean
}

/** Whether the sign-in may change workflow files, and where a person sees to it. */
export type ForgeGrant = {
  workflows: boolean
  /** The App's permissions, and its installation on the account. */
  appPage: string | null
  installationPage: string | null
}

/** Which checks ran where nothing kept them from it. Names are untrusted. */
export type ForgeCheckHistory = {
  /** On the pull request's newest commit without conflicts. Null: none seen. */
  own: string[] | null
  /** On each of the last ones merged into the same branch, newest first. */
  merged: string[][]
  /** The commits all of these ran on, in the same order. */
  commits?: string[]
}

/** One run on a branch of one workflow, or of one check without a workflow. */
export type ForgeBranchRun = {
  /** The same for every run of that workflow or check. */
  key: string
  name: string
  workflow: boolean
  /** "ignored": cancelled or skipped, which says nothing. */
  state: "running" | "passed" | "failed" | "ignored"
  /** Somebody, or something, ended it before it was done. */
  cancelled?: boolean
  /** What `again` and `describeFailure` take. Null: it cannot be asked for. */
  suiteId: string | null
  sha: string
  title: string
  /** The pull request that brought the commit. */
  pull: number | null
  url: string | null
  startedAt: Date
  finishedAt: Date | null
  /** The workflow was deleted or turned off since. */
  gone: boolean
}

/**
 * What only a signed delivery says about an issue event. A later read of the
 * forge does not show who did what, so this travels from the webhook alone.
 */
export type ForgeDeliveryFacts = {
  /** Who did this: the numeric id. */
  senderId?: string
  /** An "opened" that is really a move from another repository. */
  transferred?: boolean
  /** What an edit changed from. */
  previousTitle?: string
  previousBody?: string
}

export type ForgeAccount = {
  id: string
  login: string
  /** "User", "Bot" or "Organization". */
  type: string
  avatarUrl: string | null
  createdAt: Date | null
}

export type ForgeEvent = { repo: RepoName; deliveryId: string } & (
  | {
      type: "issue"
      action: "opened" | "edited" | "reopened" | "closed"
      issue: ForgeIssue
      delivery?: ForgeDeliveryFacts
    }
  | {
      type: "issue_comment"
      issueNumber: number
      comment: ForgeComment
      /** The issue it is on, where the delivery carries it. */
      issue?: ForgeIssue
      /** It is on a pull request. */
      pull?: boolean
    }
  | { type: "pull_request_closed"; number: number; merged: boolean }
  /** Opened, pushed to, retitled and the like: the list of them is old. */
  | { type: "pull_request_changed"; number: number }
  /** Commits reached the default branch, by whatever way. */
  | { type: "main_pushed" }
  /** Checks on some commit finished: what the list says of them is old. */
  | { type: "checks_finished"; branches: string[] }
)

export type ForgeRepository = {
  fullName: RepoName
  private: boolean
  archived: boolean
  /** What the forge says it is. Left out: nothing. */
  description?: string
}

/** TOO_LARGE: the forge cuts the list of files off, and always will. */
export type CompareErrorCode =
  | "INVALID"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "UNAVAILABLE"
  | "TOO_LARGE"

/**
 * NO_WORKFLOWS: it changes workflow files, and the App lacks the permission for
 * that. RULE: a required review or a branch rule is in the way.
 */
export type RefusalCode =
  Exclude<CompareErrorCode, "TOO_LARGE"> | "NO_WORKFLOWS" | "RULE"

export interface ForgeAdapter {
  /** What the sign-in reaches. `truncated` when the list was cut off. */
  listRepositories(): Promise<
    Result<{ repositories: ForgeRepository[]; truncated: boolean }>
  >
  /** `missing` names the permissions the token lacks. */
  verifyAccess(
    repo: RepoName,
  ): Promise<Result<{ defaultBranch: string; missing: string[] }>>
  /** Asked anew each time. */
  readGrant(): Promise<Result<ForgeGrant>>
  /** Checked on the raw body, before parsing it. */
  verifyWebhook(headers: Headers, rawBody: string, secret: string): boolean
  /** Null for an event Kaido ignores. */
  parseWebhook(headers: Headers, body: unknown): ForgeEvent | null
  ensureWebhook(
    repo: RepoName,
    url: string,
    secret: string,
  ): Promise<Result<{ externalId: string }>>
  /**
   * Open and closed ones changed since then, or with `state`, every open one.
   * Never pull requests. `truncated` when the list was cut off.
   */
  listIssues(
    repo: RepoName,
    since?: Date,
    state?: "open",
  ): Promise<Result<{ issues: ForgeIssue[]; truncated?: boolean }>>
  createIssue(
    repo: RepoName,
    input: { title: string; body: string; labels?: string[] },
  ): Promise<Result<{ issue: ForgeIssue }>>
  commentOnIssue(
    repo: RepoName,
    number: number,
    body: string,
  ): Promise<Result<{ commentId: string }>>
  /** Whether a comment since then holds these words: one of Kaido's own marks. */
  hasComment(
    repo: RepoName,
    number: number,
    mark: string,
    since: Date,
  ): Promise<Result<{ found: boolean }>>
  closeIssue(repo: RepoName, number: number): Promise<Result>
  getBranch(
    repo: RepoName,
    name: string,
  ): Promise<Result<{ branch: { name: string; sha: string } | null }>>
  compare(
    repo: RepoName,
    base: string,
    head: string,
  ): Promise<
    Result<
      {
        files: string[]
        additions: number
        deletions: number
        /** The same with each file's patch, as in `readPullFiles`. */
        changes?: ForgeFileChange[]
      },
      CompareErrorCode
    >
  >
  /**
   * What a pull request changes, with each file's patch: hunks of a unified
   * diff. Null where the forge leaves it out. Paths and patches are untrusted.
   */
  readPullFiles(
    repo: RepoName,
    number: number,
  ): Promise<Result<{ files: ForgeFileChange[] }>>
  /**
   * These files where `head` left `base`, and at `head`. A folder stands for
   * the files right in it. One that is at neither is left out.
   */
  readFiles(
    repo: RepoName,
    input: { base: string; head: string; paths: string[] },
  ): Promise<Result<{ files: ForgeFileText[] }, CompareErrorCode>>
  /**
   * Where the default branch has this text, with the lines around it. A few
   * places at most. Untrusted. No places proves nothing: the forge's search
   * does not cover every repository, and does not say so.
   */
  findText(
    repo: RepoName,
    text: string,
  ): Promise<Result<{ places: ForgePlace[] }>>
  /**
   * The same by reading the files of a branch, without those that `skip`
   * names: a few places for each text, in the same order. `complete`: every
   * other file with code was read, so what was not found is not there.
   * TOO_LARGE: there is too much to read.
   */
  searchFiles(
    repo: RepoName,
    input: { branch: string; texts: string[]; skip: (path: string) => boolean },
  ): Promise<
    Result<{ found: ForgePlace[][]; complete: boolean }, CompareErrorCode>
  >
  /**
   * The commits of `head` that `base` does not have. TOO_LARGE: not all of
   * them can be listed.
   */
  commitsSince(
    repo: RepoName,
    base: string,
    head: string,
  ): Promise<Result<{ commits: ForgeCommit[] }, CompareErrorCode>>
  /**
   * The newest push to a branch: the commit it ended at, when it was made and
   * by which account, which a commit does not say. Null: the forge knows of
   * none.
   */
  readLastPush(
    repo: RepoName,
    branch: string,
  ): Promise<
    Result<{ push: { sha: string; by: string | null; at: Date } | null }>
  >
  /** Every open one, newest first. `truncated` when the list was cut off. */
  listOpenPullRequests(repo: RepoName): Promise<
    Result<{
      pullRequests: ForgeOpenPullRequest[]
      truncated: boolean
      /** Null where the forge does not say. */
      defaultBranch: string | null
    }>
  >
  /** `except`: a commit to leave out, as its checks may still be to come. */
  readCheckHistory(
    repo: RepoName,
    input: { number: number; base: string; except: string },
  ): Promise<Result<ForgeCheckHistory>>
  /**
   * The runs on the newest commits of the default branch and of `second`, and
   * those of `again` as they are now. `missing`: of `again`, deleted since.
   */
  readBranchRuns(
    repo: RepoName,
    input: { second: string | null; again: string[] },
  ): Promise<
    Result<{
      branches: { name: string; runs: ForgeBranchRun[] }[]
      again: ForgeBranchRun[]
      missing: string[]
    }>
  >
  /**
   * Why a run failed, as far as the App may read it. `suiteId` can be one
   * check's own id. `check`: only that one. `setup`: all that failed did so
   * while its machine was set up, for a reason that passes by itself.
   */
  describeFailure(
    repo: RepoName,
    suiteId: string,
    check: string | null,
  ): Promise<
    Result<{ step: string | null; output: string | null; setup?: boolean }>
  >
  /** The newest one from this branch, or the newest into `base`. */
  findPullRequest(
    repo: RepoName,
    headBranch: string,
    base?: string,
  ): Promise<Result<{ pullRequest: ForgePullRequest | null }>>
  openPullRequest(
    repo: RepoName,
    input: {
      head: string
      base: string
      title: string
      body: string
      labels?: string[]
    },
  ): Promise<Result<{ pullRequest: ForgePullRequest }>>
  getChecks(
    repo: RepoName,
    ref: string,
  ): Promise<Result<{ state: ForgeCheckRun["state"]; runs: ForgeCheckRun[] }>>
  getPullRequest(
    repo: RepoName,
    number: number,
  ): Promise<Result<{ pullRequest: ForgePullRequestState }>>
  /**
   * Moves a branch forward to a commit. Never forces: history stays.
   * `workflows`: the permission for workflow files may be used, if it needs it.
   */
  advanceBranch(
    repo: RepoName,
    branch: string,
    sha: string,
    options?: { workflows: boolean },
  ): Promise<Result<object, RefusalCode>>
  /**
   * A new branch at a commit. With `empty`, at a new commit without changes on
   * top of that one, with this message. CONFLICT or INVALID: it exists.
   */
  createBranch(
    repo: RepoName,
    name: string,
    sha: string,
    options?: { empty: string },
  ): Promise<Result<{ sha: string }>>
  /**
   * The first commit of an empty repository, with this one file. It makes the
   * default branch. CONFLICT or INVALID: the file exists.
   */
  createFirstCommit(
    repo: RepoName,
    file: { path: string; text: string; message: string },
  ): Promise<Result<{ sha: string }>>
  /**
   * Puts a commit without changes on a branch whose head is `sha`, so that its
   * checks run again. INVALID: the branch has moved.
   */
  pushEmpty(
    repo: RepoName,
    branch: string,
    sha: string,
    message: string,
  ): Promise<Result<{ sha: string }>>
  /** Every branch. `truncated` when the list was cut off. */
  listBranches(
    repo: RepoName,
  ): Promise<Result<{ branches: ForgeBranch[]; truncated: boolean }>>
  /** Asked anew each time. Null: there is no such branch. */
  readBranchUse(
    repo: RepoName,
    name: string,
  ): Promise<Result<{ use: ForgeBranchUse | null }>>
  /** Also ok where there is no such branch. */
  deleteBranch(repo: RepoName, name: string): Promise<Result>
  /**
   * Merges a branch or a commit into a branch by a merge commit. CONFLICT: they clash.
   * `sha` is null when there was nothing to bring in. `workflows`: as in
   * `advanceBranch`.
   */
  mergeBranch(
    repo: RepoName,
    input: { into: string; from: string; message?: string },
    options?: { workflows: boolean },
  ): Promise<Result<{ sha: string | null }, RefusalCode>>
  /**
   * `byTeam`: whoever opened it may write to the repository. `reopened`: it was
   * closed before, and somebody opened it again.
   */
  readPullStanding(
    repo: RepoName,
    number: number,
  ): Promise<Result<{ byTeam: boolean; reopened: boolean }>>
  /** Without a merge. Its branch stays. */
  closePullRequest(repo: RepoName, number: number): Promise<Result>
  /**
   * Merges only while the pull request's head is still `headSha`. With
   * `squashFirst`, by the first of squash, merge commit and rebase that the
   * repository allows; else by a merge commit. With `workflows`, it
   * changes workflow files, and a person pressed or the model finds the change
   * fine: only then is that permission used.
   * `said` is the forge's own reason: short, untrusted, without secrets.
   */
  mergePullRequest(
    repo: RepoName,
    number: number,
    headSha: string,
    options?: { squashFirst: boolean; workflows?: boolean },
  ): Promise<Result<{ sha: string }, RefusalCode, { said: string | null }>>
  /** Null when no account has that login. */
  findUser(login: string): Promise<Result<{ account: ForgeAccount | null }>>
  /** By numeric id, which shows the login as it is now. */
  findUserById(id: string): Promise<Result<{ account: ForgeAccount | null }>>
  addLabels(repo: RepoName, number: number, labels: string[]): Promise<Result>
}
