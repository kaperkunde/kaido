import { posix } from "node:path"

import { ok, type Result } from "@kaperkunde/next-kit"
import picomatch from "picomatch"

import type {
  CompareErrorCode,
  ForgeAdapter,
  RepoName,
} from "@/lib/core/contracts/forge"

import { fieldsOf, listOf, parseWorkflow } from "./workflow-rules"

/**
 * What the scripts that a workflow runs run in turn. Read are shell scripts,
 * JavaScript and TypeScript, Makefiles, the RUN lines of a Dockerfile and the
 * repository's own actions. All else, a name that is put together, a file that
 * is not there and what is too deep or too much is `open`: it could be anything.
 */

/** Where to read the files. `head` is what would be merged into `base`. */
export type Change = {
  forge: ForgeAdapter
  repo: RepoName
  base: string
  head: string
}

/** How many files deep, and how many for one change. */
const LEVELS = 4
const FILES_MAX = 60
const PATHS_MAX = 400

export const CODE = /\.[cm]?[jt]sx?$/
const SHELL = /\.(?:sh|bash|zsh|ksh)$/i
const FOREIGN = /\.(?:py|rb|pl|php|ps1|bat|cmd|fish|lua|groovy)$/i
const DOCKERFILE = /(?:^|\/)(?:Dockerfile|Containerfile)[^/]*$|\.dockerfile$/i
const MAKEFILE = /(?:^|\/)(?:GNU)?makefile$|\.mk$/i
const ACTION = /(?:^|\/)action\.ya?ml$/

const isScript = (path: string) =>
  [CODE, SHELL, FOREIGN, DOCKERFILE, MAKEFILE].some((one) => one.test(path))

/** Whether a file is one that something runs, as far as its name says. */
const looksRun = (path: string) =>
  isScript(path) || ACTION.test(path) || /(?:^|\/)[^./]+$/.test(path)
/** The same, with what names commands. */
export const canRun = (path: string) =>
  looksRun(path) || /(?:^|\/)package\.json$/.test(path)

/** `words`: values of which nobody knows whether they are run. */
type Kind = "shell" | "code" | "words"
export type Piece = { kind: Kind; text: string; folder: string }

/** Paths of which each that exists is followed. */
type Ref = {
  paths: string[]
  /** It has to be there: else nobody can say what runs. */
  needed: boolean
  match?: (path: string) => boolean
}

/** Stands for what a command between $( ) gives. */
const GIVEN = "$KAIDO_GIVEN"
/** Not the repository's, wherever they lead. */
const ELSEWHERE = /^(?:HOME|RUNNER_TEMP|RUNNER_TOOL_CACHE|TMPDIR)$/

/** Shell text without comments, links and what is nested in it. */
function flat(text: string): string {
  let rest = text
    .replace(/\\\r?\n/g, " ")
    .replace(/^[ \t]*#.*$/gm, "")
    .replace(/\b[a-z][\w+.-]*:\/\/[^\s"'`)]+/gi, " ")
    .replace(/\$\{\{.*?\}\}/gs, GIVEN)
  const inside: string[] = []
  for (let i = 0; i < 5; i++) {
    rest = rest.replace(/\$\(([^()]*)\)|`([^`]*)`/g, (_, a, b) => {
      inside.push(String(a ?? b))
      return GIVEN
    })
  }
  return [rest, ...inside].join("\n")
}

const RUNNER =
  "(?:bash|sh|zsh|ksh|source|\\.|node|tsx|ts-node|bun|deno|python3?|ruby|perl|pwsh)"
const VARIABLE = "[\"']?\\$\\{?[\\w@*]+[^\\s/;&|)]*[\"']?(?=[\\s;&|)]|$)"
/** What runs is only known once it runs. */
const HIDDEN = [
  new RegExp(`(?:^|[\\s;&|(])${RUNNER}\\s+(?:-[\\w-]+\\s+)*${VARIABLE}`, "m"),
  new RegExp(
    `(?:^|[;&|(])[ \\t]*(?:(?:then|do|else|exec|sudo|time)\\s+)*(?!["']?\\$[@*])${VARIABLE}`,
    "m",
  ),
  /\beval\s+["']?\$(?!KAIDO_GIVEN)/,
  new RegExp(`\\bxargs\\b[^\\n;|]*\\b${RUNNER.replace("\\.|", "")}\\b`),
]
const HIDDEN_CODE = [
  /\b(?:import|require)\(\s*[^\s"'`)]/,
  /\b(?:spawn|execFile|fork)(?:Sync)?\(\s*(?!process\.execPath)[\w$]/,
  /(?<![.\w])exec(?:Sync)?\(\s*[\w$]/,
]

const ENDINGS = ["", ".ts", ".tsx", ".mts", ".js", ".mjs", ".cjs", ".jsx"]
const inside = (path: string) => {
  const clean = posix.normalize(path).replace(/^\/+|\/+$/g, "")
  return clean === "." || clean.startsWith("..") ? null : clean
}
const under = (folders: string[], name: string) => [
  ...new Set(
    folders.flatMap((folder) => inside(posix.join(folder, name)) ?? []),
  ),
]

/** What one word names, null: nothing, "open": nobody can say. */
function refOf(
  word: string,
  folders: string[],
  kind: Kind,
  /** Code that may only name files, not run them. */
  quiet: boolean,
) {
  let name = word.replace(/[.,:]+$/, "")
  const starts = /^\$\{?(\w+)\}?/
  for (let at = starts.exec(name); at; at = starts.exec(name)) {
    if (ELSEWHERE.test(at[1]!)) return null
    name = name.slice(at[0].length)
    if (!name.startsWith("/")) return isScript(word) ? "open" : null
    name = name.replace(/^\/+/, "")
  }
  // Nothing of the repository: made by the machine, or installed.
  if (/^[/~-]/.test(name) || /(?:^|\/)node_modules\//.test(name)) return null
  if (name.length > 300) return null
  if (name.includes("$")) return isScript(name) ? "open" : null
  if (name === "make") {
    return { paths: under(folders, "Makefile"), needed: false }
  }
  if (/[*?{]/.test(name)) {
    if (!name.includes("/") && !isScript(name)) return null
    // In code it is most often the setting of a tool.
    if (quiet && CODE.test(name)) return null
    const folder = posix.dirname(name)
    if (/[*?{]/.test(folder)) return isScript(name) ? "open" : null
    const globs = under(folders, name)
    if (folder === ".") return isScript(name) ? "open" : null
    return {
      paths: under(folders, folder),
      needed: false,
      match: (path: string) =>
        isScript(path) && globs.some((glob) => picomatch.isMatch(path, glob)),
    }
  }
  const script = isScript(name)
  if (!script && !name.includes("/")) return null
  return {
    paths: under(folders, name),
    // In code it can be any text.
    needed: script && kind !== "words" && !(quiet && CODE.test(name)),
  }
}

const IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`]((?:\.{1,2}|[@~])\/[^"'`]+)["'`]/g

/** What a text runs. */
function refsIn({ kind, text, folder }: Piece): { refs: Ref[]; open: boolean } {
  const refs: Ref[] = []
  let open = false
  const plain =
    kind === "code"
      ? text.replace(/^\s*\/\/.*$/gm, "").replace(/\b[a-z]+:\/\/\S+/gi, " ")
      : flat(text)
  const folders = [folder, ""]
  for (const [, to] of plain.matchAll(
    /\b(?:cd|make\s+-C)\s+["']?([\w./-]+)/g,
  )) {
    folders.push(...folders.map((one) => posix.join(one, to!)))
    if (folders.length > 16) return { refs, open: true }
  }
  const from = (kind === "code" && [...plain.matchAll(IMPORT)]) || []
  for (const [, name] of from) {
    // Data and styles run nothing.
    if (/\.(?:json|css|svg|png|txt|md|ya?ml)$/.test(name!)) continue
    const alias = /^[@~]\//.test(name!)
    const at = under(
      alias ? ["", "src"] : [folder],
      name!.replace(/^[@~]\//, ""),
    )
    refs.push({
      needed: true,
      paths: at.flatMap((path) => [
        ...ENDINGS.map((ending) => path + ending),
        ...(CODE.test(path)
          ? ENDINGS.slice(1).map((ending) => path.replace(CODE, ending))
          : ENDINGS.slice(1).map((ending) => `${path}/index${ending}`)),
      ]),
    })
  }
  const quiet =
    kind === "code" && !/child_process|\bexeca\b|\bzx\b|Bun\.spawn/.test(text)
  const code = kind === "code" ? plain.replace(IMPORT, " ") : plain
  for (const word of code.split(/[\s"'`;&|()<>=,[\]]+/)) {
    const ref = word && refOf(word, folders, kind, quiet)
    if (ref === "open") open ||= kind !== "words"
    else if (ref && ref.paths.length > 0) refs.push(ref)
  }
  const hidden = { shell: HIDDEN, code: HIDDEN_CODE, words: [] }[kind]
  return { refs, open: open || hidden.some((one) => one.test(plain)) }
}

/** What a file runs, or null: Kaido does not read such a file. */
function piecesOf(path: string, text: string): Piece[] | null {
  const folder = posix.dirname(path)
  const piece = (kind: Kind, words: string, at = folder) => [
    { kind, text: words, folder: at === "." ? "" : at },
  ]
  if (ACTION.test(path)) {
    const runs = fieldsOf(parseWorkflow(text)?.runs)
    if (Object.keys(runs).length === 0) return null
    const files = [runs.main, runs.pre, runs.post, runs.image]
      .filter((one) => typeof one === "string" && !one.includes("://"))
      .map((one) => `./${String(one)}`)
    return [
      ...piece("shell", files.join("\n")),
      ...listOf(runs.steps).flatMap((step) => stepPieces(fieldsOf(step))),
    ]
  }
  if (DOCKERFILE.test(path)) {
    const lines = text.replace(/\\\r?\n/g, " ").match(/^\s*RUN\s.*$/gim) ?? []
    return piece("shell", lines.join("\n").replace(/^\s*RUN\s/gim, ""))
  }
  if (MAKEFILE.test(path)) {
    return piece(
      "shell",
      text
        .replace(/\$\((?:MAKE)\)/g, "make")
        .replace(/\$\((\w+)\)/g, "${$1}")
        .replace(/^\t[@+-]+/gm, "\t"),
    )
  }
  const first = /^#!.*/.exec(text)?.[0]
  if (CODE.test(path) || /\b(?:node|tsx|bun|deno)\b/.test(first ?? "")) {
    return piece("code", text)
  }
  return SHELL.test(path) || (!FOREIGN.test(path) && /sh\b/.test(first ?? "sh"))
    ? piece("shell", text)
    : null
}

/** What a step of a workflow or of an action runs. */
export function stepPieces(step: Record<string, unknown>): Piece[] {
  const uses = typeof step.uses === "string" ? step.uses : ""
  const at = step["working-directory"]
  const folder = typeof at === "string" && !at.includes("$") ? at : ""
  return [
    ...(typeof step.run === "string"
      ? [{ kind: "shell" as const, text: step.run, folder }]
      : []),
    ...(uses.startsWith("./")
      ? [
          {
            kind: "words" as const,
            text: `${uses}/action.yml ${uses}/action.yaml`,
            folder: "",
          },
        ]
      : []),
    ...Object.entries(fieldsOf(step.with)).flatMap(([key, value]) =>
      typeof value !== "string"
        ? []
        : [
            {
              kind: key === "script" ? ("code" as const) : ("words" as const),
              text: value,
              folder: "",
            },
          ],
    ),
  ]
}

export type Trail = {
  /** The text of each file that is run on the way. */
  texts: string[]
  /** Not all that is run could be followed. */
  open: boolean
}

/**
 * Follows each start through the files it runs. `more`: what a text runs by
 * another name, such as a script of the package.
 */
export async function follow(
  change: Change,
  starts: Piece[][],
  more: (text: string) => { commands: string[]; open: boolean },
): Promise<Result<{ trails: Trail[] }, CompareErrorCode>> {
  /** By the path asked for: the files there. Null: not readable. */
  const read = new Map<string, Map<string, string | null>>()
  const used = new Set<string>()
  const trails = starts.map((next) => ({
    texts: [] as string[],
    open: false,
    seen: new Set<string>(),
    next,
  }))
  for (let level = 0; level <= LEVELS; level++) {
    const asked = trails.map((trail) => {
      const pieces = trail.next.flatMap((piece) => {
        const { commands, open } = more(piece.text)
        trail.open ||= open
        trail.texts.push(...commands)
        return [
          piece,
          ...commands.map((text) => ({
            kind: "shell" as const,
            text,
            folder: "",
          })),
        ]
      })
      return pieces.flatMap((piece) => {
        const { refs, open } = refsIn(piece)
        trail.open ||= open
        return refs
      })
    })
    const paths = [
      ...new Set(asked.flatMap((refs) => refs.flatMap((ref) => ref.paths))),
    ].filter((path) => !read.has(path))
    if (read.size + paths.length > PATHS_MAX) {
      for (const [i, trail] of trails.entries()) {
        trail.open ||= asked[i]!.length > 0
      }
      break
    }
    if (paths.length > 0) {
      const { forge, repo, base, head } = change
      const found = await forge.readFiles(repo, { base, head, paths })
      if (!found.ok) return found
      for (const path of paths) {
        read.set(
          path,
          new Map(
            found.files
              .filter(
                (file) =>
                  file.path === path || posix.dirname(file.path) === path,
              )
              .map((file) => [
                file.path,
                file.complete ? (file.after ?? file.before) : null,
              ]),
          ),
        )
      }
    }
    for (const [i, trail] of trails.entries()) {
      trail.next = []
      for (const { paths, needed, match } of asked[i]!) {
        const files = paths.flatMap((path) =>
          [...(read.get(path) ?? [])].filter(([file]) =>
            match ? match(file) : file === path,
          ),
        )
        if (needed && files.length === 0) trail.open = true
        for (const [path, text] of files) {
          if (trail.seen.has(path)) continue
          trail.seen.add(path)
          used.add(path)
          // A value may name any file: only what can be run is followed.
          if (!looksRun(path)) continue
          const pieces = text === null ? null : piecesOf(path, text)
          if (!pieces || level === LEVELS || used.size > FILES_MAX) {
            trail.open = true
          }
          trail.texts.push(...(pieces ?? []).map((piece) => piece.text))
          trail.next.push(...(pieces ?? []))
        }
      }
    }
    if (used.size > FILES_MAX) {
      for (const trail of trails) trail.open ||= trail.next.length > 0
      break
    }
  }
  return ok({ trails: trails.map(({ texts, open }) => ({ texts, open })) })
}
