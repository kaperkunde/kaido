import type {
  ForgeAdapter,
  ForgePlace,
  RepoName,
} from "@/lib/core/contracts/forge"

/** Where the app's code uses a dependency, and how sure that is. */

export const LOCK =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|[\w.-]+\.lockb?|pnpm-lock\.yaml|go\.sum)$/i
export const MANIFEST =
  /(^|\/)(package\.json|composer\.json|pyproject\.toml|Cargo\.toml|Pipfile|go\.mod|requirements[\w.-]*\.txt)$/i
const DOCS = /\.(md|markdown|rst|adoc)$/i

/** Its name there does not say that anything uses it. */
const noUse = (path: string) =>
  LOCK.test(path) || MANIFEST.test(path) || DOCS.test(path)

export type Uses = { name: string } & (
  | { state: "found"; places: ForgePlace[] }
  /** Every file was read, and none has the name. */
  | { state: "absent" }
  /** Nobody knows: never a sign that it is unused. */
  | { state: "unknown" }
)

/**
 * The forge's search first, as it is one request. It finds nothing in a
 * repository it does not cover either, so then the files are read.
 */
export async function findUses(
  forge: ForgeAdapter,
  repo: RepoName,
  branch: string,
  names: string[],
): Promise<Uses[]> {
  const searched = new Map<string, ForgePlace[]>()
  for (const name of names) {
    const result = await forge.findText(repo, name)
    const places = result.ok
      ? result.places.filter(({ path }) => !noUse(path))
      : []
    if (places.length > 0) searched.set(name, places)
  }
  const texts = names.filter((name) => !searched.has(name))
  const read =
    texts.length > 0
      ? await forge.searchFiles(repo, { branch, texts, skip: noUse })
      : null
  return names.map((name) => {
    const places =
      searched.get(name) ?? (read?.ok ? read.found[texts.indexOf(name)] : null)
    if (places?.length) return { name, state: "found", places }
    return { name, state: read?.ok && read.complete ? "absent" : "unknown" }
  })
}
