import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type {
  CompareErrorCode,
  ForgeFileText,
  RepoName,
} from "@/lib/core/contracts/forge"

import { forgeRequest, type ForgeClient } from "../http"
import { parseRepoName } from "../repo-name"
import { graphqlUrl, refusal } from "./pulls"

/** Whole files at both ends of a change, over GraphQL. */

/** What one request asks for. */
const BATCH_PATHS = 25

const BLOB = "... on Blob { text isBinary isTruncated }"

type Blob = {
  text?: string | null
  isBinary?: boolean | null
  isTruncated?: boolean
}
type Found =
  | (Blob & {
      entries?: { name: string; type: string; object: Blob | null }[]
    })
  | null
type Answer = {
  data?: { repository?: Record<string, Found> | null }
  errors?: { type?: string }[]
}

const refPath = (ref: string) =>
  ref.split("/").map(encodeURIComponent).join("/")

/** Undefined: it is there, but not as a whole text. */
const textOf = (blob: Blob | null): string | undefined =>
  typeof blob?.text === "string" && !blob.isBinary && !blob.isTruncated
    ? blob.text
    : undefined

/** The files at one path: itself, or those right in the folder. */
function filesAt(path: string, found: Found): [string, string | undefined][] {
  if (!found) return []
  return found.entries
    ? found.entries
        .filter(({ type }) => type === "blob")
        .map(({ name, object }) => [`${path}/${name}`, textOf(object)])
    : [[path, textOf(found)]]
}

export async function readGithubTexts(
  client: ForgeClient,
  repo: RepoName,
  input: { base: string; head: string; paths: string[] },
): Promise<Result<{ files: ForgeFileText[] }, CompareErrorCode>> {
  const parsed = parseRepoName(repo)
  if (!parsed) return fail("INVALID", "That is not a repository name.")
  const compared = await forgeRequest<{ merge_base_commit: { sha: string } }>(
    client,
    "GET",
    `/repos/${parsed}/compare/${refPath(input.base)}...${refPath(input.head)}?per_page=1`,
  )
  if (!compared.ok) return compared
  const from = compared.data.merge_base_commit.sha

  const [owner, name] = parsed.split("/")
  const files: ForgeFileText[] = []
  for (let at = 0; at < input.paths.length; at += BATCH_PATHS) {
    const paths = input.paths.slice(at, at + BATCH_PATHS)
    // Paths go in as variables: nothing in a name can change the query.
    const names = paths.flatMap((_, i) => [`b${i}`, `a${i}`])
    const response = await forgeRequest<Answer>(
      client,
      "POST",
      graphqlUrl(client.base),
      {
        query: `query($owner: String!, $name: String!, ${names.map((one) => `$${one}: String!`).join(", ")}) {
  repository(owner: $owner, name: $name) {
${names.map((one) => `    ${one}: object(expression: $${one}) { ${BLOB} ... on Tree { entries { name type object { ${BLOB} } } } }`).join("\n")}
  }
}`,
        variables: {
          owner,
          name,
          ...Object.fromEntries(
            paths.flatMap((path, i) => [
              [`b${i}`, `${from}:${path}`],
              [`a${i}`, `${input.head}:${path}`],
            ]),
          ),
        },
      },
    )
    if (!response.ok) return response
    const { data, errors = [] } = response.data
    const found = data?.repository
    if (!found || errors.length > 0) return refusal(errors, "the files")
    paths.forEach((path, i) => {
      const before = new Map(filesAt(path, found[`b${i}`] ?? null))
      const after = new Map(filesAt(path, found[`a${i}`] ?? null))
      for (const file of new Set([...before.keys(), ...after.keys()])) {
        files.push({
          path: file,
          before: before.get(file) ?? null,
          after: after.get(file) ?? null,
          complete: [before, after].every(
            (side) => !side.has(file) || side.get(file) !== undefined,
          ),
        })
      }
    })
  }
  return ok({ files })
}
