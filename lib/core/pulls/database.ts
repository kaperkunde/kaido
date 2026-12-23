import type { ForgeFileChange } from "@/lib/core/contracts/forge"

/**
 * Which pull requests move a database to another major version. Their checks
 * start with an empty one, so they pass; the real one does not start on its old
 * data. Read from the diff: a title proves nothing. Only names from the lists
 * here and digits come out of it, never words of the pull request.
 */

export const DATABASES = {
  postgres: "Postgres",
  mysql: "MySQL",
  mariadb: "MariaDB",
  mongo: "MongoDB",
  elasticsearch: "Elasticsearch",
  opensearch: "OpenSearch",
  cassandra: "Cassandra",
  neo4j: "Neo4j",
  influxdb: "InfluxDB",
} as const
export type Database = keyof typeof DATABASES

export type DatabaseMove = { database: Database; from: string; to: string }

/** Words in an image's name. The first list with one of them decides. */
const NAMES: [Database, string[]][] = [
  [
    "postgres",
    [
      ...["postgres", "postgresql", "postgis", "pgvector", "pgvecto"],
      ...["timescaledb", "paradedb"],
    ],
  ],
  ["mongo", ["mongo", "mongodb"]],
  ["mariadb", ["mariadb"]],
  ["mysql", ["mysql", "percona"]],
  ["elasticsearch", ["elasticsearch"]],
  ["opensearch", ["opensearch"]],
  ["cassandra", ["cassandra"]],
  ["neo4j", ["neo4j"]],
  ["influxdb", ["influxdb"]],
]

/** An image that works with a database and is none. */
const TOOLS = new Set(
  (
    "exporter backup backups client operator proxy admin express dashboards " +
    "router shell tools init dump restore reaper meta bouncer pgbouncer pgpool"
  ).split(" "),
)

/** Its tags start with the version of Postgres, not with its own. */
const TAGGED_AS_POSTGRES = ["postgres", "postgresql", "postgis"]

const TEST_WORDS = new Set(
  (
    "test tests testing e2e ci spec specs fixture fixtures mock mocks " +
    "testdata playwright cypress"
  ).split(" "),
)
const CI_PATH =
  /(^|\/)(\.(github|gitlab|gitlab-ci|circleci|forgejo|gitea|woodpecker|buildkite|drone|travis)([./]|$)|(bitbucket|azure)-pipelines)/i

const forTests = (name: string) =>
  name
    .toLowerCase()
    .split(/[/._-]/)
    .some((word) => TEST_WORDS.has(word))

const DOCKERFILE =
  /(^|\/)([\w.-]+\.)?(Dockerfile|Containerfile)([.-][\w.-]+)?$/i
const CONFIG = /\.(ya?ml|json|toml|hcl|tf|tfvars|nix|container)$/i

/** "latest" where the tag names no version. Null: it cannot be told. */
function versionOf(
  database: Database,
  words: string[],
  tag: string | undefined,
): string | null {
  if (!tag) return "latest"
  if (tag.includes("$")) return null
  if (database === "postgres") {
    const named = /(?:^|[-_.])pg(\d{1,2})(?!\d)/i.exec(tag)
    if (named) return named[1]!
  }
  if (!/\d/.test(tag)) return "latest"
  if (
    database === "postgres" &&
    !words.some((word) => TAGGED_AS_POSTGRES.includes(word))
  ) {
    return null
  }
  const found = /^v?(\d{1,4})(?!\d)(?:\.(\d{1,3}))?/i.exec(tag)
  if (!found) return null
  const [, major = "", minor] = found
  // Back then the second number was a major version too.
  const old =
    (database === "postgres" && Number(major) < 10) ||
    (database === "mongo" && Number(major) < 5)
  return old && minor ? `${major}.${minor}` : major
}

type Found = { database: Database; version: string }

function readImage(image: string): Found | null {
  const last = image.split("@")[0]!.split("/").at(-1)!
  const [name = "", tag] = last.split(":")
  const words = name.toLowerCase().split(/[-_.]/)
  if (words.some((word) => TOOLS.has(word))) return null
  const database = NAMES.find(([, names]) =>
    names.some((word) => words.includes(word)),
  )?.[0]
  const version = database && versionOf(database, words, tag)
  return database && version ? { database, version } : null
}

const FROM = /^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i
const IMAGE =
  /^\s*(?:-\s+)?["']?[\w.-]*image(?:name)?["']?\s*[:=]\s*(?:&\S+\s+)?["']?([^\s"',#]+)/i
/** Helm and Kustomize have the tag on a line of its own. */
const TAG = /^\s*(?:-\s+)?["']?(?:newTag|tag)["']?\s*[:=]\s*["']?([^\s"',#]+)/
const NAME =
  /^\s*(?:-\s+)?["']?(?:repository|newName|name|image)["']?\s*[:=]\s*["']?([^\s"',#]+)/
const SET = /^\s*(?:ARG\s+|ENV\s+)?([A-Za-z_]\w*)=["']?([\w.-]+)/

const indent = (line: string) => line.search(/\S/)

/** The key a line stands under, such as the name of its service. */
function parentOf(lines: string[], at: number): string {
  for (let i = at - 1; i >= 0 && lines[i] !== ""; i--) {
    const key = /^\s*["']?([\w.-]+)["']?\s*:\s*$/.exec(lines[i]!)
    if (key && indent(lines[i]!) < indent(lines[at]!)) return key[1]!
  }
  return ""
}

function imagesIn(lines: string[], dockerfile: boolean): Found[] {
  const set = new Map<string, string>()
  for (const line of lines) {
    const [, name, value] = SET.exec(line) ?? []
    if (name && value) set.set(name, value)
  }
  const filled = (text: string) =>
    text.replace(
      /\$\{(\w+)(?::?-([^}]*))?\}|\$(\w+)/g,
      (whole, braced?: string, fallback?: string, bare?: string) =>
        fallback ?? set.get(braced ?? bare ?? "") ?? whole,
    )
  return lines.flatMap((line, at) => {
    let image: string | undefined
    if (dockerfile) {
      const [, from, stage = ""] = FROM.exec(line) ?? []
      if (!forTests(stage)) image = from
    } else if (!forTests(parentOf(lines, at))) {
      image = IMAGE.exec(line)?.[1]
      const tag = TAG.exec(line)?.[1]
      if (tag) {
        const near = [at - 1, at + 1, at - 2, at + 2, at - 3, at + 3]
          .map((i) => NAME.exec(lines[i] ?? "")?.[1])
          .find((name) => name && readImage(name))
        if (near) image = `${near}:${tag}`
      }
    }
    return (image && readImage(filled(image))) || []
  })
}

/** Each side of the hunks: what was there, and what is there after. */
function sides(patch: string) {
  const before: string[] = []
  const after: string[] = []
  for (const line of patch.split(/\r?\n/)) {
    const text = line.slice(1)
    if (line.startsWith("@@")) {
      // Keeps the hunks apart.
      before.push("")
      after.push("")
    } else if (line.startsWith("-")) before.push(text)
    else if (line.startsWith("+")) after.push(text)
    else if (line.startsWith(" ")) {
      before.push(text)
      after.push(text)
    }
  }
  return { before, after }
}

/** What `list` has more of than `other`. */
function beyond(list: Found[], other: Found[]): Found[] {
  const rest = [...other]
  return list.filter((row) => {
    const at = rest.findIndex(
      (one) => one.database === row.database && one.version === row.version,
    )
    if (at === -1) return true
    rest.splice(at, 1)
    return false
  })
}

const MOVES_MAX = 5

export function databaseMoves(files: ForgeFileChange[]): DatabaseMove[] {
  const moves = new Map<string, DatabaseMove>()
  for (const { path, patch } of files) {
    const dockerfile = DOCKERFILE.test(path)
    if (!patch || !(dockerfile || CONFIG.test(path))) continue
    if (CI_PATH.test(path) || forTests(path)) continue
    const { before, after } = sides(patch)
    const old = imagesIn(before, dockerfile)
    const now = imagesIn(after, dockerfile)
    const added = beyond(now, old)
    for (const { database, version: from } of beyond(old, now)) {
      const at = added.findIndex((row) => row.database === database)
      if (at === -1) continue
      const [{ version: to }] = added.splice(at, 1) as [Found]
      // Pinning "latest" says nothing of what ran until now.
      if (from === "latest") continue
      moves.set(`${database} ${from} ${to}`, { database, from, to })
    }
  }
  return [...moves.values()].slice(0, MOVES_MAX)
}
