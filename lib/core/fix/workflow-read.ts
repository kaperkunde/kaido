import { parseDocument } from "yaml"

/**
 * Reads workflows, and tells by its words what publishes, deploys, has secrets
 * or reaches another system. That says what the model has to see
 * (`workflow-judge.ts`), never whether a change is fine.
 */

type Fields = Record<string, unknown>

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
 * Aliases are filled in; a merge key is a key like any other. Null: it cannot be
 * read for sure.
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

/** What starts a workflow, by its name, in whatever way it is written. */
const startsOf = (workflow: Fields): Fields =>
  isFields(workflow.on)
    ? workflow.on
    : Object.fromEntries(listOf(workflow.on).map((name) => [String(name), ""]))

/** Whether every pull request runs a workflow already, before it is merged. */
export const runsUnmerged = (text: string) =>
  Object.hasOwn(startsOf(parseWorkflow(text) ?? {}), "pull_request")
