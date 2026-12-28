import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type {
  CompareErrorCode,
  ForgePlace,
  RepoName,
} from "@/lib/core/contracts/forge"

import { forgeRequest, type ForgeClient } from "../http"
import { parseRepoName } from "../repo-name"
import { graphqlUrl, refusal } from "./pulls"

/**
 * Looks for texts in the files themselves. GitHub's code search answers with
 * nothing for a repository it does not cover, so only this can say that
 * something is not there. Not from an archive: one leaves out what
 * .gitattributes tells it to.
 */

const FILES_MAX = 4000
const BYTES_MAX = 20_000_000
/** What one request asks for. */
const BATCH_FILES = 100
const BATCH_BYTES = 1_000_000

const PLACES_MAX = 10
const LINES_MAX = 3
const LINE_MAX = 200

/** Pictures, fonts, archives and data: no code to read there. */
const NO_CODE =
  /\.(png|jpe?g|gif|webp|avif|ico|icns|bmp|svg|woff2?|ttf|otf|eot|mp[34]|webm|mov|wav|ogg|pdf|zip|gz|tgz|jar|wasm|csv|tsv|map|snap)$/i

type Entry = { path: string; type: string; sha: string; size?: number }
type Blob = {
  text: string | null
  isBinary: boolean | null
  isTruncated: boolean
} | null
type Answer = {
  data?: { repository?: Record<string, Blob> | null }
  errors?: { type?: string; path?: (string | number)[] }[]
}

function inBatches(files: Entry[]): Entry[][] {
  const batches: Entry[][] = []
  let bytes = Infinity
  for (const file of files) {
    const size = file.size ?? 0
    if (bytes + size > BATCH_BYTES || batches.at(-1)!.length >= BATCH_FILES) {
      batches.push([])
      bytes = 0
    }
    batches.at(-1)!.push(file)
    bytes += size
  }
  return batches
}

/** As a word of its own: "ws" is not in "news". */
const wordOf = (text: string) =>
  new RegExp(
    `(?<![\\w-])${text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&")}(?![\\w-])`,
    "i",
  )

function linesWith(text: string, word: RegExp): string | null {
  if (!word.test(text)) return null
  return text
    .split(/\r?\n/)
    .flatMap((line) => {
      const at = line.search(word)
      // Built files have everything on one line.
      const from = Math.max(0, at - LINE_MAX / 2)
      return at < 0 ? [] : [line.slice(from, from + LINE_MAX)]
    })
    .slice(0, LINES_MAX)
    .join("\n")
}

export async function searchGithubFiles(
  client: ForgeClient,
  repo: RepoName,
  input: { branch: string; texts: string[]; skip: (path: string) => boolean },
): Promise<
  Result<{ found: ForgePlace[][]; complete: boolean }, CompareErrorCode>
> {
  const name = parseRepoName(repo)
  if (!name) return fail("INVALID", "That is not a repository name.")
  const branch = await forgeRequest<{ commit: { sha: string } }>(
    client,
    "GET",
    `/repos/${name}/branches/${encodeURIComponent(input.branch)}`,
  )
  if (!branch.ok) return branch
  const tree = await forgeRequest<{ tree: Entry[]; truncated: boolean }>(
    client,
    "GET",
    `/repos/${name}/git/trees/${branch.data.commit.sha}?recursive=1`,
  )
  if (!tree.ok) return tree
  const files = tree.data.tree.filter(
    ({ type, path }) =>
      type === "blob" && !NO_CODE.test(path) && !input.skip(path),
  )
  const bytes = files.reduce((sum, { size }) => sum + (size ?? 0), 0)
  if (
    tree.data.truncated ||
    files.length > FILES_MAX ||
    bytes > BYTES_MAX ||
    files.some(({ sha }) => !/^[0-9a-f]+$/.test(sha))
  ) {
    return fail("TOO_LARGE", "The code is too large to read.")
  }

  const [owner, repository] = name.split("/")
  const words = input.texts.map(wordOf)
  const found: ForgePlace[][] = words.map(() => [])
  // A submodule's files are in another repository: nobody looked there.
  let complete = tree.data.tree.every(({ type }) => type !== "commit")
  for (const batch of inBatches(files)) {
    if (found.every((places) => places.length >= PLACES_MAX)) break
    const response = await forgeRequest<Answer>(
      client,
      "POST",
      graphqlUrl(client.base),
      {
        query: `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
${batch.map(({ sha }, i) => `    f${i}: object(oid: "${sha}") { ... on Blob { text isBinary isTruncated } }`).join("\n")}
  }
}`,
        variables: { owner, name: repository },
      },
    )
    if (!response.ok) return response
    const { data, errors = [] } = response.data
    const blobs = data?.repository
    if (!blobs || errors.length > 0) return refusal(errors, "the files")
    batch.forEach(({ path }, i) => {
      const blob = blobs[`f${i}`]
      if (blob?.isBinary) return
      if (typeof blob?.text !== "string" || blob.isTruncated) complete = false
      const text = blob?.text ?? ""
      words.forEach((word, at) => {
        const lines = linesWith(text, word)
        if (lines !== null && found[at]!.length < PLACES_MAX) {
          found[at]!.push({ path, lines })
        }
      })
    })
  }
  return ok({ found, complete })
}
