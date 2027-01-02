import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeBranchRun, RepoName } from "@/lib/core/contracts/forge"

import { forgeRequest, type ForgeClient } from "../http"
import { parseRepoName } from "../repo-name"
import { graphqlUrl, refusal } from "./pulls"
import { failedInSetup } from "./setup-failure"

/**
 * What ran on a main branch, over GraphQL: the check suites of its newest
 * commits. The App has `checks: read` and `statuses: read` but not
 * `actions: read`, which every install's owner would have to accept. So the
 * name, trigger and state of a workflow are used where GitHub shows them, and
 * without them each job stands for itself. Logs need `actions: read`: only the
 * errors GitHub notes on a check are read.
 */

const ACTIONS = "github-actions"
/** Set off by issues, comments or pull requests: not about this branch. */
const ELSEWHERE =
  /^(issue|pull_request|discussion|label|milestone|watch|fork|member|project|star)/
/** Refused alone, these leave an answer that can be used. */
const OPTIONAL = [
  "workflowRun",
  "status",
  "associatedPullRequests",
  "steps",
  "annotations",
  "again",
]

export const BRANCH_QUERY = `query($owner: String!, $name: String!, $second: String!, $two: Boolean!, $again: [ID!]!) {
  repository(owner: $owner, name: $name) {
    main: defaultBranchRef { ...Branch }
    second: ref(qualifiedName: $second) @include(if: $two) { ...Branch }
  }
  again: nodes(ids: $again) { ... on CheckSuite { ...Suite commit { ...Head } } }
}
fragment Branch on Ref {
  name
  target { ... on Commit { history(first: 20) { nodes {
    ...Head
    status { contexts { context state targetUrl createdAt } }
    checkSuites(last: 20) { nodes { ...Suite } }
  } } } }
}
fragment Head on Commit {
  oid messageHeadline
  associatedPullRequests(first: 1) { nodes { number } }
}
fragment Suite on CheckSuite {
  id status conclusion createdAt updatedAt
  branch { name }
  app { slug }
  workflowRun { event url workflow { databaseId name state } }
  checkRuns(first: 50, filterBy: {checkType: LATEST}) {
    nodes { name status conclusion detailsUrl completedAt }
  }
}`

export const FAILURE_QUERY = `query($id: ID!) {
  node(id: $id) {
    ... on CheckSuite {
      checkRuns(first: 50, filterBy: {checkType: LATEST}) { nodes { ...Failed } }
    }
    ...Failed
  }
}
fragment Failed on CheckRun {
  name conclusion title summary
  steps(first: 100) { nodes { name conclusion } }
  annotations(first: 50) { nodes {
    annotationLevel title message path location { start { line } }
  } }
}`

type Nodes<T> = { nodes: (T | null)[] | null } | null

type Head = {
  oid: string
  messageHeadline: string
  associatedPullRequests?: Nodes<{ number: number }>
}

type Suite = {
  id: string
  status: string
  conclusion: string | null
  createdAt: string
  updatedAt: string
  branch: { name: string } | null
  app: { slug: string } | null
  workflowRun: {
    event: string
    url: string
    workflow: { databaseId: number; name: string; state: string }
  } | null
  checkRuns: Nodes<{
    name: string
    status: string
    conclusion: string | null
    detailsUrl: string | null
    completedAt: string | null
  }>
}

type Commit = Head & {
  status: {
    contexts: {
      context: string
      state: string
      targetUrl: string | null
      createdAt: string
    }[]
  } | null
  checkSuites: Nodes<Suite>
}

type Branch = {
  name: string
  target: { history?: Nodes<Commit> } | null
} | null

type Failed = {
  name: string
  conclusion: string | null
  title: string | null
  summary: string | null
  steps?: Nodes<{ name: string; conclusion: string | null }>
  annotations?: Nodes<{
    annotationLevel: string | null
    title: string | null
    message: string
    path?: string | null
    location?: { start?: { line: number } | null } | null
  }>
}

type Note = NonNullable<
  NonNullable<NonNullable<Failed["annotations"]>["nodes"]>[number]
>

type Answer<T> = {
  data?: T | null
  errors?: { type?: string; path?: (string | number)[] }[]
}

const listOf = <T>(from: Nodes<T> | undefined): T[] =>
  (from?.nodes ?? []).filter((node) => node !== null)

const FAILED = new Set(["FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ERROR"])
const PASSED = new Set(["SUCCESS", "NEUTRAL"])

function stateOf(
  status: string,
  conclusion: string | null,
): ForgeBranchRun["state"] {
  if (status !== "COMPLETED") return "running"
  if (FAILED.has(conclusion ?? "")) return "failed"
  return PASSED.has(conclusion ?? "") ? "passed" : "ignored"
}

const lastOf = (dates: (string | null)[]) =>
  dates
    .filter((date) => date !== null)
    .sort()
    .at(-1)

const about = (head: Head) => ({
  sha: head.oid,
  title: head.messageHeadline,
  pull: listOf(head.associatedPullRequests)[0]?.number ?? null,
})

/** One run for a workflow; one for each check where none is shown. */
function runsOf(suite: Suite, head: Head): ForgeBranchRun[] {
  const checks = listOf(suite.checkRuns)
  const shared = {
    ...about(head),
    suiteId: suite.id,
    startedAt: new Date(suite.createdAt),
  }
  const run = suite.workflowRun
  if (run) {
    if (ELSEWHERE.test(run.event)) return []
    const state = stateOf(suite.status, suite.conclusion)
    const failed = checks.find((check) => FAILED.has(check.conclusion ?? ""))
    const ended =
      lastOf(checks.map((check) => check.completedAt)) ?? suite.updatedAt
    return [
      {
        ...shared,
        key: `workflow:${run.workflow.databaseId}`,
        name: run.workflow.name,
        workflow: true,
        state,
        ...(suite.conclusion === "CANCELLED" && { cancelled: true }),
        url: failed?.detailsUrl ?? run.url,
        finishedAt: state === "running" ? null : new Date(ended),
        gone: run.workflow.state !== "ACTIVE",
      },
    ]
  }
  return checks.map((check) => {
    const state = stateOf(check.status, check.conclusion)
    return {
      ...shared,
      key: `check:${suite.app?.slug ?? ""}/${check.name}`,
      name: check.name,
      workflow: false,
      state,
      url: check.detailsUrl,
      finishedAt:
        state === "running"
          ? null
          : new Date(check.completedAt ?? suite.updatedAt),
      gone: false,
    }
  })
}

/** A commit can be on several branches: only what ran for this one counts. */
const ranFor = (suite: Suite, branch: string) =>
  suite.branch
    ? suite.branch.name === branch
    : // GitHub's own runs always name theirs, unless it was deleted.
      suite.app?.slug !== ACTIONS

function branchRuns(name: string, commits: Commit[]): ForgeBranchRun[] {
  return commits.flatMap((commit) => [
    ...listOf(commit.checkSuites)
      .filter((suite) => ranFor(suite, name))
      .flatMap((suite) => runsOf(suite, commit)),
    ...(commit.status?.contexts ?? []).map((status): ForgeBranchRun => {
      const waiting = status.state === "PENDING" || status.state === "EXPECTED"
      const at = new Date(status.createdAt)
      return {
        ...about(commit),
        key: `status:${status.context}`,
        name: status.context,
        workflow: false,
        state: stateOf(waiting ? "PENDING" : "COMPLETED", status.state),
        suiteId: null,
        url: status.targetUrl,
        startedAt: at,
        finishedAt: waiting ? null : at,
        gone: false,
      }
    }),
  ])
}

async function ask<T>(
  client: ForgeClient,
  query: string,
  variables: Record<string, unknown>,
  usable: (data: T | null | undefined) => boolean,
): Promise<Result<{ data: T }>> {
  const response = await forgeRequest<Answer<T>>(
    client,
    "POST",
    graphqlUrl(client.base),
    { query, variables },
  )
  if (!response.ok) return response
  const { data, errors = [] } = response.data
  const minor = errors.every((error) =>
    error.path?.some((part) => OPTIONAL.includes(String(part))),
  )
  if (!data || !minor || !usable(data)) {
    return refusal(errors, "what ran on the main branch")
  }
  return ok({ data })
}

export async function readGithubBranches(
  client: ForgeClient,
  repo: RepoName,
  { second, again }: { second: string | null; again: string[] },
) {
  const name = parseRepoName(repo)
  if (!name) return fail("INVALID", "That is not a repository name.")
  const [owner, repository] = name.split("/")
  type Found = {
    repository: { main: Branch; second?: Branch } | null
    again: ((Suite & { commit: Head }) | object | null)[] | null
  }
  const answer = await ask<Found>(
    client,
    BRANCH_QUERY,
    {
      owner,
      name: repository,
      second: `refs/heads/${second ?? ""}`,
      two: second !== null,
      again,
    },
    (data) => Boolean(data?.repository),
  )
  if (!answer.ok) return answer
  const { main, second: other } = answer.data.repository!
  const branches = [main, other?.name === main?.name ? null : other]
    .filter((branch) => branch != null)
    .map((branch) => ({
      name: branch.name,
      runs: branchRuns(branch.name, listOf(branch.target?.history)),
    }))
  const asked = answer.data.again
  return ok({
    branches,
    again: (asked ?? []).flatMap((suite) =>
      suite && "commit" in suite ? runsOf(suite, suite.commit) : [],
    ),
    // Refused altogether says nothing about any of them.
    missing: asked ? again.filter((_, index) => asked[index] === null) : [],
  })
}

/** As many as `FAILURE_QUERY` asks for. */
const JOBS_MAX = 50
/** As many lines of all errors together are told, each up to this long. */
const EXCERPT_LINES = 12
const EXCERPT_WIDTH = 200
const MORE = "There are more errors than these."
/** What GitHub notes on every step that fails, whatever went wrong in it. */
const ONLY_EXIT = /^Process completed with exit code \d+\.?$/

const linesOf = (text: string | null | undefined) =>
  (text ?? "").split(/\r?\n/).filter((line) => line.trim())

/** Where it is and what it is called, then what it says, the first lines first. */
function noteLines({ title, message, path, location }: Note): string[] {
  const name = title?.trim() ?? ""
  // GitHub's own notes are on a folder that is no place in the code.
  const file = path && path !== ".github" ? path : ""
  const line = location?.start?.line
  const place = file && line ? `${file}:${line}` : file
  const head =
    file && name.startsWith(file)
      ? `${place}${name.slice(file.length)}`
      : file && name.includes(file)
        ? name
        : [place, name].filter(Boolean).join(" ")
  const said = linesOf(message)
  // Playwright begins with the name once more, as "1) name ─────".
  const again = said[0]?.replace(/^\s*\d+\)\s+|[\s─]+$/g, "") === name
  const [first = "", ...rest] = again ? said.slice(1) : said
  if (!head) return [first, ...rest]
  // On a line of its own where a long name would push the error out of it.
  const joined = [head, first.trim()].filter(Boolean).join(": ")
  return joined.length <= EXCERPT_WIDTH
    ? [joined, ...rest]
    : [head, first, ...rest].filter(Boolean)
}

/**
 * Every error with its first lines, which name the test and what it expected.
 * What follows is a diff or a stack that can fill all the room there is.
 */
function excerpt(notes: Note[]): string[] {
  const telling = notes.filter((note) => !ONLY_EXIT.test(note.message.trim()))
  const errors = (telling.length > 0 ? telling : notes).map(noteLines)
  const each = Math.max(2, Math.floor(EXCERPT_LINES / errors.length))
  const lines = errors.flatMap((error) => error.slice(0, each))
  return lines.length > EXCERPT_LINES
    ? [...lines.slice(0, EXCERPT_LINES - 1), MORE]
    : lines
}

export async function describeGithubFailure(
  client: ForgeClient,
  suiteId: string,
  check: string | null,
): Promise<
  Result<{ step: string | null; output: string | null; setup?: boolean }>
> {
  type Node = { checkRuns?: Nodes<Failed> } | Failed
  const answer = await ask<{ node: Node | null }>(
    client,
    FAILURE_QUERY,
    { id: suiteId },
    (data) => Boolean(data?.node),
  )
  if (!answer.ok) return answer
  const node = answer.data.node
  const jobs = (
    node && "name" in node ? [node] : listOf(node?.checkRuns)
  ).filter((run) => check === null || run.name === check)
  const broken = jobs.filter((run) => FAILED.has(run.conclusion ?? ""))
  // A job that no runner took is cancelled, and says so.
  const failed =
    broken.length > 0
      ? broken
      : jobs.filter((run) => run.conclusion === "CANCELLED")
  const [first] = failed
  if (!first) return ok({ step: null, output: null })
  const step = listOf(first.steps).find((row) =>
    FAILED.has(row.conclusion ?? ""),
  )
  // The errors come first: whoever has less room cuts at the end.
  const lines = [
    ...excerpt(
      failed.flatMap((run) =>
        listOf(run.annotations).filter(
          (note) => note.annotationLevel === "FAILURE",
        ),
      ),
    ),
    ...failed.flatMap((run) => [run.title, run.summary]),
  ]
  return ok({
    step: step ? `${first.name}: ${step.name}` : first.name,
    output: lines.filter(Boolean).join("\n") || null,
    // With as many jobs as are asked for, others may not show.
    ...(jobs.length < JOBS_MAX &&
      broken.length > 0 &&
      broken.every((run) =>
        failedInSetup(
          listOf(run.steps),
          listOf(run.annotations)
            .filter((note) => note.annotationLevel === "FAILURE")
            .map((note) => note.message),
        ),
      ) && { setup: true }),
  })
}
