import { isDeepStrictEqual } from "node:util"

import { parseDocument } from "yaml"

import type { ForgeFileChange, ForgeFileText } from "@/lib/core/contracts/forge"
import { WORKFLOW_JUDGE } from "@/lib/strings/fix"

/**
 * What a change to workflows may do at most for a model to be asked whether it
 * is routine. It is read from the whole files, parsed, before and after. Only
 * what is named here gets through: names, concurrency, time limits, jobs that
 * wait for fewer others, GitHub's own machines, and the version and cache of a
 * tool that is set up. In a workflow that can only read, has no secrets and
 * delivers nothing, also a start by hand and the version of an image. Comments
 * and layout do not show here at all.
 */

type Fields = Record<string, unknown>
/** Why a person has to look, or null. */
type Why = string | null

export const WORKFLOWS = ".github/workflows"
export const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/

export const SECRET =
  /\bsecrets\b|token|passw|credential|api[_-]?key|private[_-]?key/i
export const DELIVERS =
  /publish|deploy|releas|docker\s+push|\bpush["']?\s*:\s*["']?true/i

/** What a step gets at secrets by, the run's own token too. */
export const GIVES_SECRETS = /\bsecrets\b|github\.token/i
/** Tools that change another system. */
const REACHES_OUT =
  /\b(?:kubectl|kubernetes|k8s|kustomize|helm|helmfile|argocd|skaffold|eksctl|nomad|ssh|scp|sftp|rsync|terraform|terragrunt|tofu|pulumi|ansible|cdk|serverless|aws|gcloud|gsutil|az|doctl|fly|flyctl|heroku|vercel|netlify|wrangler|firebase|twine|psql|git\s+push|gh\s+workflow\s+run)\b/i
/** The same, for one command: what it has in it, in this order. */
const COMMANDS = [
  [/\bdocker[\s-]/, /\bcompose\s/, /\s(?:up|start|restart|run|exec|down)\b/],
  // A request that names a hook, or that sends something.
  [
    /\b(?:curl|wget)\s/,
    /[Hh][Oo][Oo][Kk]|\s-[a-zA-Z]*[XdFT]|\s--(?:request|data|form|json|upload-file|post|method|body)\b/,
  ],
]
/** Where one command ends. A single "&" is most often a part of an address. */
const NEXT_COMMAND = /\n|\||&&|;\s/

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value)
export const fieldsOf = (value: unknown): Fields =>
  isFields(value) ? value : {}
export const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value === undefined ? [] : [value]

/**
 * What YAML does not allow, and what parsers do not all take for the end of a
 * line, or for the same one: a carriage return alone, U+0085, U+2028, U+2029
 * and a byte order mark that is not at the start.
 */
const ODD =
  /\r(?!\n)|[\u2028\u2029]|(?<!^)\ufeff|[^\t\n\r\x20-\x7e\u00a0-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u

/**
 * Every value stays the text it was written as, so that 20.1 is not 20.10.
 * Aliases are filled in; a merge key is a key like any other, which nothing
 * here lets change. Null: it cannot be read for sure.
 */
export function parseWorkflow(text: string): Fields | null {
  if (ODD.test(text)) return null
  // A directive could change how the rest is read.
  if (/^%/m.test(text)) return null
  try {
    const document = parseDocument(text, { schema: "failsafe" })
    if (document.errors.length > 0 || document.warnings.length > 0) return null
    const value: unknown = document.toJS({ maxAliasCount: 100 })
    return isFields(value) ? value : null
  } catch {
    return null
  }
}

const changedKeys = (before: Fields, after: Fields) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !isDeepStrictEqual(before[key], after[key]),
  )

/** What a field is about, where no change to it is routine. */
const FIELDS: Record<string, string> = {
  on: WORKFLOW_JUDGE.triggers,
  permissions: WORKFLOW_JUDGE.permissions,
  secrets: WORKFLOW_JUDGE.secrets,
  env: WORKFLOW_JUDGE.env,
  environment: WORKFLOW_JUDGE.deploy,
  if: WORKFLOW_JUDGE.weaker,
  "continue-on-error": WORKFLOW_JUDGE.weaker,
  strategy: WORKFLOW_JUDGE.weaker,
  needs: WORKFLOW_JUDGE.needs,
  "runs-on": WORKFLOW_JUDGE.machine,
  container: WORKFLOW_JUDGE.image,
  services: WORKFLOW_JUDGE.image,
  uses: WORKFLOW_JUDGE.newAction,
  run: WORKFLOW_JUDGE.command,
  shell: WORKFLOW_JUDGE.command,
  "working-directory": WORKFLOW_JUDGE.command,
  defaults: WORKFLOW_JUDGE.command,
}

const notRoutine = (key: string, before: Fields, after: Fields): string =>
  Object.hasOwn(FIELDS, key)
    ? FIELDS[key]!
    : SECRET.test(JSON.stringify([key, before[key], after[key]]))
      ? WORKFLOW_JUDGE.secrets
      : WORKFLOW_JUDGE.other

/** What a group or a cache may be named after: nothing that could be secret. */
const NAMED_AFTER =
  /^(github\.(workflow|ref|ref_name|head_ref|base_ref|sha|run_id|run_number|event_name|job|repository|event\.(number|pull_request\.(number|draft|head\.(sha|ref))))|runner\.(os|arch)|matrix\.[\w-]+|hashFiles|format|startsWith|contains|true|false)$/

function isHarmless(value: unknown): boolean {
  if (value === undefined) return true
  if (typeof value !== "string") return false
  const rest = value.replace(/\$\{\{(.*?)\}\}/gs, (_, inside: string) => {
    const code = inside.replace(/'[^']*'/g, " ")
    const names = code.match(/[a-z_][\w.-]*/gi) ?? []
    // Brackets reach a field by a name that is put together.
    return !code.includes("[") && names.every((name) => NAMED_AFTER.test(name))
      ? ""
      : "${{"
  })
  return !rest.includes("${{")
}

const isName = (value: unknown) =>
  value === undefined || (typeof value === "string" && !value.includes("${{"))

function isConcurrency(value: unknown): boolean {
  if (!isFields(value)) return isHarmless(value)
  return Object.entries(value).every(
    ([key, one]) =>
      ["group", "cancel-in-progress"].includes(key) && isHarmless(one),
  )
}

/** Every name and value in it, as it is written. */
const textsIn = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : Object.entries(Object(value)).flatMap(([key, one]) => [
        key,
        ...textsIn(one),
      ])

/** Line by line, with those that go on in the next one put together. */
export function reachesOut(value: unknown): boolean {
  const text = textsIn(value)
    .join("\n")
    .replace(/\\\r?\n/g, " ")
  return (
    REACHES_OUT.test(text) ||
    text.split(NEXT_COMMAND).some((command) =>
      COMMANDS.some((parts) => {
        // Each is looked for once, however long the command is.
        let rest = command
        return parts.every((part) => {
          const at = rest.search(part)
          rest = rest.slice(at)
          return at >= 0
        })
      }),
    )
  )
}

/** A right with which a job can publish or deploy. */
const MAY_DELIVER =
  /write-all|"(?:contents|packages|deployments|pages|id-token)":"write"/

/** Whether a workflow publishes or deploys, or may, as far as Kaido can tell. */
const delivers = (path: string, workflow: Fields) =>
  DELIVERS.test(JSON.stringify([path, workflow])) ||
  MAY_DELIVER.test(JSON.stringify(workflow)) ||
  GIVES_SECRETS.test(JSON.stringify(workflow)) ||
  reachesOut(workflow) ||
  Object.values(fieldsOf(workflow.jobs))
    .map(fieldsOf)
    // What another workflow does cannot be told from here.
    .some((job) => job.environment !== undefined || job.uses !== undefined)

/** Whether each job has rights that are written down, and none to change. */
function onlyReads(workflow: Fields): boolean {
  return Object.values(fieldsOf(workflow.jobs)).every((job) => {
    const rights = fieldsOf(job).permissions ?? workflow.permissions
    return isFields(rights)
      ? Object.values(rights).every((one) => one === "read" || one === "none")
      : rights === "read-all"
  })
}

/** What starts a workflow, by its name, in whatever way it is written. */
const startsOf = (workflow: Fields): Fields =>
  isFields(workflow.on)
    ? workflow.on
    : Object.fromEntries(listOf(workflow.on).map((name) => [String(name), ""]))

const BY_HAND = "workflow_dispatch"

/** Whether all that changes is that a person can start it too, with no inputs. */
function addsByHand(before: Fields, after: Fields): boolean {
  const { [BY_HAND]: added, ...rest } = startsOf(after)
  return (
    isDeepStrictEqual({ ...startsOf(before) }, rest) &&
    (added === "" || (isFields(added) && Object.keys(added).length === 0))
  )
}

/** Whether a changed workflow that `byRule` let through can now start by hand. */
export function startsByHand({ before, after }: ForgeFileText): boolean {
  const [was, is] = [before, after].map((text) => parseWorkflow(text ?? ""))
  return !!was && !!is && !isDeepStrictEqual(was.on, is.on)
}

/** Whether every pull request runs a workflow already, before it is merged. */
export const runsUnmerged = (text: string) =>
  Object.hasOwn(startsOf(parseWorkflow(text) ?? {}), "pull_request")

/** It depends on what started the run. */
const BY_EVENT =
  /github\s*\.\s*(?:event|base_ref|head_ref)|github\s*\[|\(\s*github\s*\)|refs\/pull/i
/** The same, but it holds for a start by hand, whatever comes after. */
const NOT_FOR_OTHERS =
  /^\s*(?:\$\{\{)?\s*github\.event_name\s*!=\s*'(?!workflow_dispatch')\w+'\s*(?:\|\||\}\}\s*$|$)/

/**
 * Whether a job or a step may be left out of a run that a person starts. A
 * skipped check counts as passed, also in place of one that failed.
 */
const skipsByHand = (workflow: Fields) =>
  Object.values(fieldsOf(workflow.jobs))
    .flatMap((job) => [job, ...listOf(fieldsOf(job).steps)])
    .map(fieldsOf)
    .flatMap((of) => [
      ...(NOT_FOR_OTHERS.test(String(of.if)) ? [] : [of.if]),
      of["continue-on-error"],
    ])
    .some((one) => BY_EVENT.test(String(one)))

function byHandWhy(path: string, before: Fields, after: Fields): Why {
  if (!addsByHand(before, after)) return WORKFLOW_JUDGE.triggers
  // Those that run with more than the code they are about should have.
  const starts = Object.keys(startsOf(after))
  if (
    starts.some((one) => /^(?:pull_request_target|workflow_run)$/.test(one))
  ) {
    return WORKFLOW_JUDGE.triggers
  }
  if (!onlyReads(after) || delivers(path, after)) return WORKFLOW_JUDGE.byHand
  return skipsByHand(after) ? WORKFLOW_JUDGE.weaker : null
}

/** An image with a plain version: its name, and the version without numbers. */
function imageKind(value: unknown): string | null {
  const [, name, tag] =
    /^([\w./-]+(?::\d+\/[\w./-]+)?):([\w.-]+)$/.exec(String(value)) ?? []
  return name && tag && /\d/.test(tag)
    ? `${name}:${tag.replace(/\d+(?:\.\d+)*/g, "#")}`
    : null
}

/** Whether a container, or a job's services, only get other versions. */
function isImageVersion(before: unknown, after: unknown): boolean {
  if (isDeepStrictEqual(before, after)) return true
  if (!isFields(before) || !isFields(after)) {
    const kind = imageKind(before)
    return kind !== null && kind === imageKind(after)
  }
  return changedKeys(before, after).every(
    (key) => key === "image" && isImageVersion(before[key], after[key]),
  )
}

const isServiceVersion = (before: unknown, after: unknown) =>
  isFields(before) &&
  isFields(after) &&
  changedKeys(before, after).every((id) =>
    isImageVersion(before[id], after[id]),
  )

/** Every place that says what is cut off, with the group it holds for. */
const cancelsIn = (workflow: Fields) =>
  [["", workflow] as const, ...Object.entries(fieldsOf(workflow.jobs))].flatMap(
    ([id, of]) => {
      const { concurrency } = fieldsOf(of)
      return "cancel-in-progress" in fieldsOf(concurrency)
        ? [[id, concurrency]]
        : []
    },
  )

const isMinutes = (value: unknown) =>
  value === undefined ||
  (typeof value === "string" && /^[1-9]\d{0,3}$/.test(value))

/** GitHub's own limit, for a job and for a step. */
const MINUTES = "360"
const minutesOf = (of: unknown) =>
  Number(fieldsOf(of)["timeout-minutes"] ?? MINUTES)

/** Whether a job or a step of it gets less time, or may get less. */
function hasLessTime(before: Fields, after: Fields): boolean {
  const steps = listOf(after.steps)
  return [
    [before, after],
    ...listOf(before.steps).map((step, i) => [step, steps[i]]),
  ].some(([was, is]) => !(minutesOf(is) >= minutesOf(was)))
}

/** The workflow as if it had this job alone. */
function withOnly(workflow: Fields, id: string): Fields {
  const job = fieldsOf(fieldsOf(workflow.jobs)[id])
  return {
    ...workflow,
    // A job's own replace the workflow's.
    permissions: job.permissions ?? workflow.permissions ?? "",
    jobs: { [id]: job },
  }
}

const HOSTED =
  /^(ubuntu|windows|macos)-(?:latest|\d{2}|\d{2}\.\d{2}|\d{4})(?:-arm)?$/
/** One of GitHub's own standard machines: the system it runs. */
const system = (value: unknown) => {
  const [label, ...more] = listOf(value)
  return typeof label === "string" && more.length === 0
    ? HOSTED.exec(label)?.[1]
    : undefined
}

const SETUP = /^[\w.-]+\/(?:setup-[\w.-]+|[\w.-]+-setup)@/
const CACHE = /^actions\/cache(?:\/(?:save|restore))?@/
const VERSION =
  /^(?:v?\d+(?:\.(?:\d+|x|\*)){0,3}|lts\/(?:\*|[a-z]+)|latest|stable)$/i

/** One input of an action that stays the one it was. */
function isRoutineInput(
  uses: unknown,
  key: string,
  before: unknown,
  after: unknown,
): boolean {
  if (typeof uses !== "string") return false
  if (CACHE.test(uses)) {
    return ["key", "restore-keys"].includes(key) && isHarmless(after)
  }
  if (!SETUP.test(uses)) return false
  if (/^(?:[a-z]+[-_])*version$/.test(key)) {
    return [before, after].every(
      (value) => typeof value === "string" && VERSION.test(value),
    )
  }
  return ["cache", "cache-dependency-path"].includes(key) && isHarmless(after)
}

const usesIn = (steps: unknown[]) =>
  steps.flatMap((step) => {
    const { uses } = fieldsOf(step)
    return uses === undefined ? [] : [JSON.stringify(uses)]
  })

function stepsWhy(before: unknown, after: unknown): Why {
  if (!Array.isArray(before) || !Array.isArray(after)) {
    return WORKFLOW_JUDGE.command
  }
  const known = usesIn(before)
  if (usesIn(after).some((uses) => !known.includes(uses))) {
    return WORKFLOW_JUDGE.newAction
  }
  if (before.length > after.length) return WORKFLOW_JUDGE.weaker
  if (before.length < after.length) return WORKFLOW_JUDGE.command
  for (const [i, was] of before.entries()) {
    const is: unknown = after[i]
    if (isDeepStrictEqual(was, is)) continue
    if (!isFields(was) || !isFields(is)) return WORKFLOW_JUDGE.other
    for (const key of changedKeys(was, is)) {
      if (key === "name" && isName(is.name)) continue
      if (key === "timeout-minutes" && isMinutes(is[key])) continue
      if (key !== "with") return notRoutine(key, was, is)
      if (![was.with ?? {}, is.with ?? {}].every(isFields)) {
        return WORKFLOW_JUDGE.other
      }
      const [had, has] = [fieldsOf(was.with), fieldsOf(is.with)]
      const odd = changedKeys(had, has).find(
        (input) => !isRoutineInput(is.uses, input, had[input], has[input]),
      )
      if (odd !== undefined) {
        return SECRET.test(JSON.stringify([odd, had[odd], has[odd]]))
          ? WORKFLOW_JUDGE.secrets
          : WORKFLOW_JUDGE.other
      }
    }
  }
  return null
}

/** All that a job waits for, also through others. */
function waitsFor(jobs: Fields, id: string): Set<string> {
  const found = new Set<string>()
  const next = [id]
  for (let at = next.pop(); at !== undefined; at = next.pop()) {
    for (const need of listOf(fieldsOf(jobs[at]).needs).map(String)) {
      if (!found.has(need)) next.push(need)
      found.add(need)
    }
  }
  return found
}

/**
 * Whether it matters what a job waited for: it delivers, it looks at the
 * others, or it does nothing itself and stands for them.
 */
function countsOn(id: string, job: Fields): boolean {
  const text = JSON.stringify([id, job])
  return (
    "if" in job ||
    "permissions" in job ||
    "environment" in job ||
    DELIVERS.test(text) ||
    reachesOut(job) ||
    SECRET.test(text) ||
    /\bneeds\s*[.[]/.test(text) ||
    usesIn(listOf(job.steps)).length === 0
  )
}

/**
 * A job may wait for fewer others, unless it counts on them. Not for more: it
 * is skipped where one of those fails, and a skipped check counts as passed.
 */
function orderWhy(before: Fields, after: Fields): Why {
  for (const [id, job] of Object.entries(after)) {
    const [was, is] = [waitsFor(before, id), waitsFor(after, id)]
    const more = [...is].some((need) => !was.has(need))
    const fewer = [...was].some((need) => !is.has(need))
    if (more || (fewer && countsOn(id, fieldsOf(job)))) {
      return WORKFLOW_JUDGE.needs
    }
  }
  return null
}

/** How GitHub names a job's check. */
const checkName = (id: string, job: unknown) =>
  String(fieldsOf(job).name ?? id).toLowerCase()

type All = { path: string; before: Fields }[]

function jobsWhy(path: string, before: Fields, after: Fields, all: All): Why {
  if (
    !isDeepStrictEqual(Object.keys(before).sort(), Object.keys(after).sort())
  ) {
    return Object.keys(before).some((id) => !Object.hasOwn(after, id))
      ? WORKFLOW_JUDGE.weaker
      : WORKFLOW_JUDGE.command
  }
  for (const id of Object.keys(after)) {
    const [was, is] = [before[id], after[id]]
    if (isDeepStrictEqual(was, is)) continue
    if (!isFields(was) || !isFields(is)) return WORKFLOW_JUDGE.other
    for (const key of changedKeys(was, is)) {
      if (key === "name" && isName(is.name)) {
        const name = checkName(id, is)
        const taken = all.some((file) =>
          Object.entries(fieldsOf(file.before.jobs)).some(
            ([other, job]) =>
              (file.path !== path || other !== id) &&
              checkName(other, job) === name,
          ),
        )
        // "/" and "(" also name a called workflow's and a matrix's checks.
        if (taken || /[/(]/.test(name)) return WORKFLOW_JUDGE.weaker
      } else if (key === "steps") {
        const why = stepsWhy(was.steps, is.steps)
        if (why) return why
      } else if (!(
        (key === "concurrency" && isConcurrency(is[key])) ||
        (key === "timeout-minutes" && isMinutes(is[key])) ||
        // Looked at below, with all the jobs.
        key === "needs" ||
        // And these with the whole workflow.
        (key === "container" && isImageVersion(was[key], is[key])) ||
        (key === "services" && isServiceVersion(was[key], is[key])) ||
        (key === "runs-on" &&
          system(is[key]) !== undefined &&
          system(is[key]) === system(was[key]))
      )) {
        return notRoutine(key, was, is)
      }
    }
  }
  return orderWhy(before, after)
}

function fileWhy(path: string, before: Fields, after: Fields, all: All): Why {
  const why = fieldsWhy(path, before, after, all)
  if (why) return why
  // Cut off half-way, what it delivers may be left broken.
  if (
    [before, after].some((one) => delivers(path, one)) &&
    !isDeepStrictEqual(cancelsIn(before), cancelsIn(after))
  ) {
    return WORKFLOW_JUDGE.cancels
  }
  const [was, is] = [fieldsOf(before.jobs), fieldsOf(after.jobs)]
  const newImage = Object.keys(is).some((id) =>
    ["container", "services"].some(
      (key) =>
        !isDeepStrictEqual(fieldsOf(was[id])[key], fieldsOf(is[id])[key]),
    ),
  )
  if (newImage && (!onlyReads(after) || delivers(path, after))) {
    return WORKFLOW_JUDGE.image
  }
  return Object.keys(is).some(
    (id) =>
      hasLessTime(fieldsOf(was[id]), fieldsOf(is[id])) &&
      [before, after].some((one) => delivers(path, withOnly(one, id))),
  )
    ? WORKFLOW_JUDGE.lessTime
    : null
}

function fieldsWhy(path: string, before: Fields, after: Fields, all: All): Why {
  // Others can start when a workflow of some name is done.
  const followed = () =>
    all.some((file) => Object.hasOwn(startsOf(file.before), "workflow_run"))
  for (const key of changedKeys(before, after)) {
    if (key === "name" && isName(after.name)) {
      if (followed()) return WORKFLOW_JUDGE.triggers
    } else if (key === "on") {
      const why = byHandWhy(path, before, after)
      if (why) return why
      if (followed()) return WORKFLOW_JUDGE.triggers
    } else if (key === "jobs") {
      if (!isFields(before.jobs) || !isFields(after.jobs)) {
        return WORKFLOW_JUDGE.unreadable
      }
      const why = jobsWhy(path, before.jobs, after.jobs, all)
      if (why) return why
    } else if (!(key === "concurrency" && isConcurrency(after[key]))) {
      return notRoutine(key, before, after)
    }
  }
  return null
}

/**
 * Why a change under `.github` is a person's, whatever a model would say, or
 * null. `texts`: all the repository's workflows.
 */
export function byRule(
  changes: ForgeFileChange[],
  texts: ForgeFileText[],
): Why {
  const odd = texts.some(
    ({ path, before, after }) =>
      WORKFLOW.test(path) && [before, after].some((one) => ODD.test(one ?? "")),
  )
  if (odd) return WORKFLOW_JUDGE.unreadable
  const all = texts.flatMap(({ path, before }) => {
    const parsed = before === null ? null : parseWorkflow(before)
    return parsed ? [{ path, before: parsed }] : []
  })
  for (const { path, from, patch } of changes) {
    if (!WORKFLOW.test(path)) return WORKFLOW_JUDGE.otherFiles
    if (from) return WORKFLOW_JUDGE.wholeFile
    const text = texts.find((row) => row.path === path)
    if (!text?.complete) return WORKFLOW_JUDGE.unread
    if (text.before === null || text.after === null) {
      return WORKFLOW_JUDGE.wholeFile
    }
    const before = parseWorkflow(text.before)
    const after = parseWorkflow(text.after)
    if (!before || !after) return WORKFLOW_JUDGE.unreadable
    const why = fileWhy(path, before, after, all)
    if (why) return why
    // The model has to see it.
    if (!patch) return WORKFLOW_JUDGE.unread
  }
  return null
}
