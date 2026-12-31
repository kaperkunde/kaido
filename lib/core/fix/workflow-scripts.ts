import { ok, type Result } from "@kaperkunde/next-kit"
import picomatch from "picomatch"

import type {
  CompareErrorCode,
  ForgeFileChange,
  ForgeFileText,
} from "@/lib/core/contracts/forge"
import { isCi } from "@/lib/core/pulls/block"

import {
  canRun,
  CODE,
  follow,
  stepPieces,
  type Change,
  type Piece,
} from "./workflow-follow"
import {
  DELIVERS,
  fieldsOf,
  GIVES_SECRETS,
  listOf,
  parseWorkflow,
  reachesOut,
  runsUnmerged,
  SECRET,
  WORKFLOWS,
} from "./workflow-rules"

/**
 * Which changed files outside `.github` the workflows run: those that a step
 * names, also by a script of the root package.json, and those that such a file
 * runs in turn (`workflow-follow.ts`).
 */

const PACKAGE = "package.json"
/** What has to be read first to know it. */
export const RUNNERS = [WORKFLOWS, PACKAGE]

/** One step of a job. */
type Step = {
  says: string
  /** The folder of the repository's own action that it uses. */
  folder: string | null
  /** It has secrets, or may write, or delivers. */
  trusted: boolean
  /**
   * The pull request's own checks run it already, and it has nothing to lose:
   * the merge gives what it runs no more than it had.
   */
  ran: boolean
  /** What it runs. Null: it cannot be told. */
  pieces: Piece[] | null
}

/** Whether a condition may leave a job or step out of a pull request's checks. */
const mayLeaveOutUnmerged = (condition: unknown) =>
  /\bgithub\b/.test(
    String(condition ?? "").replace(
      /^\s*(?:\$\{\{)?\s*github\.event_name\s*==\s*'pull_request'\s*(?:\}\})?\s*$/,
      "",
    ),
  )

function stepsOf(text: string): Step[] {
  const workflow = parseWorkflow(text)
  // Kaido cannot tell: every file it names may be run with everything.
  if (!workflow) {
    return [
      { says: text, folder: null, trusted: true, ran: false, pieces: null },
    ]
  }
  const before = runsUnmerged(text)
  return Object.values(fieldsOf(workflow.jobs)).flatMap((value) => {
    const job = fieldsOf(value)
    const around = JSON.stringify([workflow.env, job.env, job.container])
    const powers = JSON.stringify(job.permissions ?? workflow.permissions ?? "")
    const trusted =
      GIVES_SECRETS.test(around) ||
      /write/.test(powers) ||
      job.environment !== undefined
    const defaults = [job.defaults, workflow.defaults]
      .map((one) => fieldsOf(fieldsOf(one).run)["working-directory"])
      .find((one) => one !== undefined)
    return listOf(job.steps).map((one): Step => {
      const step = fieldsOf(one)
      const uses = typeof step.uses === "string" ? step.uses : ""
      const all = JSON.stringify(step)
      const powers = trusted || GIVES_SECRETS.test(all) || DELIVERS.test(all)
      return {
        says: [step.run, ...Object.values(fieldsOf(step.with))]
          .filter((part) => typeof part === "string")
          .join("\n")
          // It only reads them, most often to name a cache.
          .replace(/\bhashFiles\([^)]*\)/g, ""),
        folder: uses.startsWith("./") ? cleaned(uses) : null,
        trusted: powers,
        ran: before && !powers && ![job.if, step.if].some(mayLeaveOutUnmerged),
        pieces: stepPieces({ "working-directory": defaults, ...step }),
      }
    })
  })
}

/** Without what leads to the repository's root. */
const cleaned = (path: string) =>
  path.replace(/^(?:\.{0,2}\/)+/, "").replace(/\/+$/, "")

/** Whether a command names this file, from whatever folder. */
function names(says: string, path: string): boolean {
  const stem = path.replace(CODE, "")
  return says
    .replace(/\$\w+/g, "")
    .split(/[^\w@./*-]+/)
    .some((word) => {
      const name = cleaned(word.replace(/\.$/, ""))
      // Only wildcards: the start of a comment, or a pattern for any text.
      if (/^[*./]*$/.test(name) || name.length > 300) return false
      const inFolder = word.includes("/")
      if (name.includes("*")) return inFolder && picomatch.isMatch(path, name)
      const is = (file: string) => file === name || file.endsWith(`/${name}`)
      return (
        path === name ||
        (/[./]/.test(word) && is(path)) ||
        (inFolder && is(stem)) ||
        (name === "make" && path === "Makefile")
      )
    })
}

function packageScripts(text: string | null | undefined): Map<string, string> {
  try {
    const { scripts } = Object(JSON.parse(text ?? "{}")) as Record<
      string,
      unknown
    >
    return new Map(
      Object.entries(fieldsOf(scripts)).filter(
        (row): row is [string, string] => typeof row[1] === "string",
      ),
    )
  } catch {
    return new Map()
  }
}

const MANAGER = "\\b(?:npm|pnpm|yarn|bun)\\b[^\\n;&|]*\\s"
const INSTALLS = new RegExp(`${MANAGER}(?:ci|i|install)(?![\\w:.-])`)
const ON_INSTALL = ["preinstall", "install", "postinstall", "prepare"]

/** The scripts of the package that a command runs, also through each other. */
function scriptsRunBy(says: string, scripts: Map<string, string>): string[] {
  const run = new Set<string>()
  const next = [says]
  for (let text = next.pop(); text !== undefined; text = next.pop()) {
    const installs = INSTALLS.test(text)
    for (const name of scripts.keys()) {
      const literal = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      const asked =
        (installs && ON_INSTALL.includes(name)) ||
        new RegExp(`${MANAGER}${literal}(?![\\w:.-])`).test(text)
      if (!asked) continue
      for (const one of [`pre${name}`, name, `post${name}`]) {
        const command = scripts.get(one)
        if (command === undefined || run.has(one)) continue
        run.add(one)
        next.push(command)
      }
    }
  }
  return [...run]
}

const RUNS = new RegExp(`${MANAGER}run\\s+(?:-\\S+\\s+)*([\\w:.-]+)`, "g")

/** What a text runs of the package, also where code calls it with a list. */
function packageRuns(says: string, scripts: Map<string, string>) {
  const text = says.replace(/["'`,[\]]/g, " ")
  return {
    names: scriptsRunBy(text, scripts),
    // One of another package, or none.
    open: [...text.matchAll(RUNS)].some(
      ([, name]) => !scripts.has(name!) && !CODE.test(name!),
    ),
  }
}

/** What each step runs in turn, also by the scripts of the package. */
const followSteps = (
  change: Change,
  steps: Step[],
  scripts: Map<string, string>,
) =>
  follow(
    change,
    steps.map(({ pieces }) => pieces ?? []),
    (text) => {
      const { names, open } = packageRuns(text, scripts)
      return {
        commands: names.map((name) => `${name}\n${scripts.get(name)}`),
        open,
      }
    },
  )

/**
 * Whether what a workflow runs publishes, deploys or reaches another system, as
 * far as its scripts can be followed. "open": they cannot, and no pull request
 * runs them before it is merged, so a start by hand would be new for them.
 */
export async function scriptsReach(
  change: Change,
  workflow: string,
  texts: ForgeFileText[],
): Promise<Result<{ reach: boolean | "open" }, CompareErrorCode>> {
  const scripts = packageScripts(
    texts.find(({ path }) => path === PACKAGE)?.after,
  )
  const steps = stepsOf(workflow)
  const followed = await followSteps(change, steps, scripts)
  if (!followed.ok) return followed
  const reach = followed.trails
    .flatMap(({ texts }) => texts)
    .some(
      (text) =>
        DELIVERS.test(text) || GIVES_SECRETS.test(text) || reachesOut(text),
    )
  const open =
    steps.some(({ pieces }) => pieces === null) ||
    followed.trails.some((trail) => trail.open !== null)
  return ok({ reach: reach || (open && !runsUnmerged(workflow) && "open") })
}

/** Text and pictures, whatever names them. */
const NEVER_RUN = /\.(?:mdx?|png|jpe?g|gif|webp|avif|ico|svg)$/i
/** Code that something else loads: JSX, tests and types. */
const LOADED = /\.[jt]sx$|\.(?:test|spec|stories|d)\.[cm]?[jt]s$/
/** Whether code does something when it is started, and not only when imported. */
const standsAlone = (text: string) =>
  /^#!/.test(text) ||
  !/^\s*(?:export\b|module\.exports\b|exports\.)/m.test(text) ||
  /\bprocess\.argv\b|\bimport\.meta\.main\b|\brequire\.main\b/.test(text)

const isRisky = (text: string) => DELIVERS.test(text) || SECRET.test(text)

/**
 * `run`: the changed files that a workflow runs. `risky`: those of them that
 * publish, deploy or read secrets, by what they hold or by the step they are in.
 * `open`: the risky ones of which Kaido only knows that they could be run, as
 * not all that the workflow's scripts run could be followed. Where that is a
 * command of a shell, only code that can be started by itself is meant.
 */
export async function scriptsIn(
  change: Change,
  texts: ForgeFileText[],
  all: ForgeFileChange[],
): Promise<
  Result<{ run: string[]; risky: string[]; open: string[] }, CompareErrorCode>
> {
  const manifest = texts.find(({ path }) => path === PACKAGE)
  const [before, after] = [
    packageScripts(manifest?.before),
    packageScripts(manifest?.after),
  ]
  if (all.every(({ path }) => isCi(path))) {
    return ok({ run: [], risky: [], open: [] })
  }
  const found = texts
    .filter(({ path }) => path !== PACKAGE)
    .flatMap(({ after }) => (after === null ? [] : stepsOf(after)))
    // What that runs in turn is mostly the app itself, by its tests.
    .map((step) => (step.ran ? { ...step, pieces: [] } : step))
  const followed = await followSteps(change, found, after)
  if (!followed.ok) return followed
  const steps = found.map((step, i) => {
    const { texts, open } = followed.trails[i]!
    const says = [step.says, ...texts].join("\n")
    return {
      ...step,
      says,
      scripts: packageRuns(says, after).names,
      trusted: step.trusted || texts.some((text) => DELIVERS.test(text)),
      open: step.pieces === null ? ("any" as const) : open,
    }
  })

  const run = new Set<string>()
  const risky = new Set<string>()
  const open = new Set<string>()
  if (all.some(({ path }) => path === PACKAGE)) {
    for (const { scripts, trusted } of steps) {
      for (const name of scripts) {
        const [was, is] = [before.get(name), after.get(name)]
        if (was === is) continue
        run.add(PACKAGE)
        if (trusted || isRisky(`${name} ${was} ${is}`)) risky.add(PACKAGE)
      }
    }
  }
  const toRead: string[] = []
  /** Code that only a command nobody knows could start: whether with powers. */
  const maybe = new Map<string, { paths: string[]; trusted: boolean }>()
  for (const { path, from } of all) {
    if (path === PACKAGE || isCi(path)) continue
    const paths = [path, ...(from ? [from] : [])]
    if (paths.every((one) => NEVER_RUN.test(one))) continue
    const by = steps.filter(({ says, folder }) =>
      paths.some(
        (one) =>
          names(says, one) ||
          (folder !== null && (folder === "" || one.startsWith(`${folder}/`))),
      ),
    )
    if (by.length > 0) run.add(path)
    else if (paths.some(canRun)) {
      by.push(...steps.filter((step) => step.open !== null))
      if (by.length > 0) open.add(path)
      if (
        by.length > 0 &&
        by.every((step) => step.open === "command") &&
        paths.every((one) => CODE.test(one))
      ) {
        if (paths.every((one) => LOADED.test(one))) continue
        maybe.set(path, { paths, trusted: by.some((step) => step.trusted) })
        toRead.push(...paths)
        continue
      }
    }
    if (by.length === 0) continue
    if (by.some((step) => step.trusted) || paths.some(isRisky)) risky.add(path)
    else toRead.push(...paths)
  }
  if (toRead.length > 0) {
    const read = await change.forge.readFiles(change.repo, {
      base: change.base,
      head: change.head,
      paths: toRead,
    })
    if (!read.ok) return read
    const said = new Map(
      read.files.map(({ path, before, after, complete }) => [
        path,
        complete ? [before, after].filter((text) => text !== null) : null,
      ]),
    )
    for (const [path, { paths, trusted }] of maybe) {
      const texts = paths.map((one) => said.get(one))
      const alone = texts.some((one) => one === null || one?.some(standsAlone))
      if (alone && (trusted || paths.some(isRisky))) risky.add(path)
      if (!alone) said.delete(path)
    }
    for (const [path, texts] of said) {
      if (!texts || isRisky(texts.join("\n"))) risky.add(path)
    }
  }
  return ok({
    run: [...run],
    risky: [...risky],
    open: [...open].filter((path) => risky.has(path)),
  })
}
