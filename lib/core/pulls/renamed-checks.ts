import { isDeepStrictEqual } from "node:util"

import { ok, type Result } from "@kaperkunde/next-kit"

import type {
  CompareErrorCode,
  ForgeAdapter,
  ForgeFileText,
  RepoName,
} from "@/lib/core/contracts/forge"
import {
  fieldsOf,
  listOf,
  parseWorkflow,
  WORKFLOW,
  WORKFLOWS,
} from "@/lib/core/fix/workflow-rules"

/**
 * Which expected checks can no longer run, as no job has their name any more:
 * it was renamed or taken out, on the base branch or by the pull request. Only
 * where the workflows prove it: a job had exactly this name before, and none
 * can have it now. All else stays expected, like a check of another service.
 */

type Workflows = Map<string, Record<string, unknown>>
/** The names of a job's checks, by "<file> <job>". */
type Jobs = Map<string, string[]>

/** Stands in a name for what only a run can tell. */
const ANY = "\0"
const EXPRESSION = /\$\{\{.*?\}\}/gs
/** How deep GitHub lets one workflow call another, about. */
const CALLS = 5
const NAMES_MAX = 256
/** How many earlier commits one look reads. */
const EARLIER_MAX = 5

const isText = (value: unknown): value is string => typeof value === "string"

/** Every combination of a matrix, or null where a run has to tell. */
function combinations(matrix: unknown): Record<string, string>[] | null {
  const fields = fieldsOf(matrix)
  const keys = Object.keys(fields)
  if (keys.length === 0 || "include" in fields || "exclude" in fields) {
    return null
  }
  let all: Record<string, string>[] = [{}]
  for (const key of keys) {
    const values = fields[key]
    if (!Array.isArray(values)) return null
    if (!values.every((one) => isText(one) && !one.includes("${{"))) return null
    if (all.length * values.length > NAMES_MAX) return null
    all = all.flatMap((one) =>
      (values as string[]).map((value) => ({ ...one, [key]: value })),
    )
  }
  return all
}

/** What GitHub calls a job, before what a workflow it calls adds. */
function labels(id: string, job: Record<string, unknown>): string[] {
  const name = isText(job.name) && job.name ? job.name : id
  const { matrix } = fieldsOf(job.strategy)
  const all = matrix === undefined ? [{}] : combinations(matrix)
  if (!name.includes("${{")) {
    if (matrix === undefined) return [name]
    return all
      ? all.map((one) => `${name} (${Object.values(one).join(", ")})`)
      : [`${name} (${ANY})`]
  }
  return (all ?? [{}]).map((one: Record<string, string>) =>
    name.replace(EXPRESSION, (expression) => {
      const key = /^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/.exec(expression)?.[1]
      return key !== undefined && Object.hasOwn(one, key) ? one[key]! : ANY
    }),
  )
}

const isOnlyCalled = (workflow: Record<string, unknown>) => {
  const on = workflow.on
  const events =
    isText(on) || Array.isArray(on) ? listOf(on) : Object.keys(fieldsOf(on))
  return events.length === 1 && events[0] === "workflow_call"
}

function jobNames(
  workflows: Workflows,
  id: string,
  job: Record<string, unknown>,
  depth = 0,
): string[] {
  const own = labels(id, job)
  if (job.uses === undefined) return own
  const path = isText(job.uses) ? job.uses.replace(/^\.\//, "") : ""
  const called = depth < CALLS ? workflows.get(path) : undefined
  // One of another repository can name its jobs as it likes.
  const inner = called
    ? Object.entries(fieldsOf(called.jobs)).flatMap(([one, of]) =>
        jobNames(workflows, one, fieldsOf(of), depth + 1),
      )
    : [ANY]
  if (own.length * inner.length > NAMES_MAX) return [ANY]
  return own.flatMap((one) => inner.map((name) => `${one} / ${name}`))
}

/** Null: a workflow cannot be read, so any job could be in it. */
function jobsOf(files: ForgeFileText[], side: "before" | "after"): Jobs | null {
  const workflows: Workflows = new Map()
  for (const file of files) {
    const text = file[side]
    if (!WORKFLOW.test(file.path)) continue
    if (!file.complete) return null
    if (text === null) continue
    const parsed = parseWorkflow(text)
    if (!parsed) return null
    workflows.set(file.path, parsed)
  }
  return new Map(
    [...workflows].flatMap(([path, workflow]) =>
      isOnlyCalled(workflow)
        ? []
        : Object.entries(fieldsOf(workflow.jobs)).map(([id, job]) => [
            `${path} ${id}`,
            jobNames(workflows, id, fieldsOf(job)),
          ]),
    ),
  )
}

/** Whether a job's name can come out as this one. */
function canBe(pattern: string, name: string): boolean {
  const parts = pattern.split(ANY)
  if (parts.length === 1) return pattern === name
  const first = parts[0]!
  const last = parts.at(-1)!
  // A matrix can add its values at the end.
  return [name, name.replace(/ \(.*\)$/s, "")].some((one) => {
    if (!one.startsWith(first)) return false
    let at = first.length
    for (const part of parts.slice(1, -1)) {
      const found = one.indexOf(part, at)
      if (found === -1) return false
      at = found + part.length
    }
    return one.length - last.length >= at && one.endsWith(last)
  })
}

const has = (jobs: Jobs, name: string) =>
  [...jobs.values()].flat().some((one) => canBe(one, name))

/**
 * `absent`: the expected checks that do not show on `head`. `ran`: those that
 * do. `earlier`: commits on which the absent ones ran, the likeliest first.
 * `reviewed`: a person who sees the pull request's own changes to workflows
 * merges it. Without that they take no check away.
 */
export async function goneChecks(
  { forge, repo }: { forge: ForgeAdapter; repo: RepoName },
  input: {
    base: string
    head: string
    absent: string[]
    ran: string[]
    earlier: string[]
    reviewed: boolean
  },
): Promise<Result<{ gone: string[] }, CompareErrorCode>> {
  const read = async (head: string) => {
    const found = await forge.readFiles(repo, {
      base: input.base,
      head,
      paths: [WORKFLOWS],
    })
    if (found.ok) return found
    const later = found.code === "UNAVAILABLE" || found.code === "RATE_LIMITED"
    // Where it cannot be told, nothing is gone.
    return later ? found : ok({ files: null })
  }
  const nothing = ok({ gone: [] })
  const change = await read(input.head)
  if (!change.ok) return change
  if (!change.files?.length) return nothing
  const newest = await read(input.base)
  if (!newest.ok) return newest
  if (!newest.files) return nothing
  const from = jobsOf(change.files, "before")
  const head = jobsOf(change.files, "after")
  const base = jobsOf(newest.files, "after")
  if (!from || !head || !base) return nothing

  // As a merge of the two has it.
  let left = input.absent.filter((name) => {
    const [was, inHead, inBase] = [from, head, base].map((jobs) =>
      has(jobs, name),
    )
    if (inHead) return was && !inBase
    return !inBase || (was && input.reviewed)
  })

  const gone: string[] = []
  const settle = (jobs: Jobs | null) => {
    if (!jobs) return
    left = left.filter((name) => {
      const had = [...jobs].filter(([, names]) => names.includes(name))
      if (had.length === 0) return true
      // The same job under its new name has to have run in its place.
      const ran = had.every(([job]) => {
        const changed = !isDeepStrictEqual(from.get(job), head.get(job))
        const now = (changed ? head : base).get(job) ?? []
        return now.every((one) => input.ran.some((run) => canBe(one, run)))
      })
      if (ran) gone.push(name)
      return false
    })
  }
  settle(from)
  settle(head)
  for (const sha of [...new Set(input.earlier)].slice(0, EARLIER_MAX)) {
    if (left.length === 0) break
    const then = await read(sha)
    if (!then.ok) return then
    settle(jobsOf(then.files ?? [], "after"))
    settle(jobsOf(then.files ?? [], "before"))
  }
  return ok({ gone })
}
