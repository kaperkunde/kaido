import { ok, type Result } from "@kaperkunde/next-kit"
import picomatch from "picomatch"

import type {
  CompareErrorCode,
  ForgeAdapter,
  ForgeFileChange,
  ForgeFileText,
  RepoName,
} from "@/lib/core/contracts/forge"
import { isCi } from "@/lib/core/pulls/block"

import {
  DELIVERS,
  fieldsOf,
  listOf,
  parseWorkflow,
  SECRET,
  WORKFLOWS,
} from "./workflow-rules"

/**
 * Which changed files outside `.github` the workflows run: those that a step
 * names, also by a script of the root package.json. What such a file runs in
 * turn is not followed.
 */

const PACKAGE = "package.json"
/** What has to be read first to know it. */
export const RUNNERS = [WORKFLOWS, PACKAGE]

/** Where to read the files. `head` is what would be merged into `base`. */
export type Change = {
  forge: ForgeAdapter
  repo: RepoName
  base: string
  head: string
}

/** One step of a job. */
type Step = {
  says: string
  /** The folder of the repository's own action that it uses. */
  folder: string | null
  /** It has secrets, or may write, or delivers. */
  trusted: boolean
}

const GIVES_SECRETS = /\bsecrets\b|github\.token/i

function stepsOf(text: string): Step[] {
  const workflow = parseWorkflow(text)
  // Kaido cannot tell: every file it names may be run with everything.
  if (!workflow) return [{ says: text, folder: null, trusted: true }]
  return Object.values(fieldsOf(workflow.jobs)).flatMap((value) => {
    const job = fieldsOf(value)
    const around = JSON.stringify([workflow.env, job.env, job.container])
    const powers = JSON.stringify(job.permissions ?? workflow.permissions ?? "")
    const trusted =
      GIVES_SECRETS.test(around) ||
      /write/.test(powers) ||
      job.environment !== undefined
    return listOf(job.steps).map((one): Step => {
      const step = fieldsOf(one)
      const uses = typeof step.uses === "string" ? step.uses : ""
      const all = JSON.stringify(step)
      return {
        says: [step.run, ...Object.values(fieldsOf(step.with))]
          .filter((part) => typeof part === "string")
          .join("\n"),
        folder: uses.startsWith("./") ? cleaned(uses) : null,
        trusted: trusted || GIVES_SECRETS.test(all) || DELIVERS.test(all),
      }
    })
  })
}

/** Without what leads to the repository's root. */
const cleaned = (path: string) =>
  path.replace(/^(?:\.{0,2}\/)+/, "").replace(/\/+$/, "")

const CODE = /\.[cm]?[jt]sx?$/

/** Whether a command names this file, from whatever folder. */
function names(says: string, path: string): boolean {
  const stem = path.replace(CODE, "")
  return says
    .replace(/\$\w+/g, "")
    .split(/[^\w@./*-]+/)
    .some((word) => {
      const name = cleaned(word.replace(/\.$/, ""))
      if (!name || name.length > 300) return false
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

const isRisky = (text: string) => DELIVERS.test(text) || SECRET.test(text)

/**
 * `run`: the changed files that a workflow runs. `risky`: those of them that
 * publish, deploy or read secrets, by what they hold or by the step they are in.
 */
export async function scriptsIn(
  change: Change,
  texts: ForgeFileText[],
  all: ForgeFileChange[],
): Promise<Result<{ run: string[]; risky: string[] }, CompareErrorCode>> {
  const manifest = texts.find(({ path }) => path === PACKAGE)
  const [before, after] = [
    packageScripts(manifest?.before),
    packageScripts(manifest?.after),
  ]
  const steps = texts
    .filter(({ path }) => path !== PACKAGE)
    .flatMap(({ after }) => (after === null ? [] : stepsOf(after)))
    .map((step) => {
      const scripts = scriptsRunBy(step.says, after)
      const commands = scripts.map((name) => `${name} ${after.get(name)}`)
      return {
        ...step,
        scripts,
        says: [step.says, ...commands].join("\n"),
        trusted: step.trusted || commands.some((text) => DELIVERS.test(text)),
      }
    })

  const run = new Set<string>()
  const risky = new Set<string>()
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
  for (const { path, from } of all) {
    if (path === PACKAGE || isCi(path)) continue
    const paths = [path, ...(from ? [from] : [])]
    const by = steps.filter(({ says, folder }) =>
      paths.some(
        (one) =>
          names(says, one) ||
          (folder !== null && (folder === "" || one.startsWith(`${folder}/`))),
      ),
    )
    if (by.length === 0) continue
    run.add(path)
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
    for (const { path, before, after, complete } of read.files) {
      if (!complete || isRisky(`${before ?? ""}\n${after ?? ""}`)) {
        risky.add(path)
      }
    }
  }
  return ok({ run: [...run], risky: [...risky] })
}
