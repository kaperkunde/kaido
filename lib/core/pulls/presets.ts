import { ok, type Result } from "@kaperkunde/next-kit"

import type {
  CompareErrorCode,
  ForgeAdapter,
  RepoName,
} from "@/lib/core/contracts/forge"
import { parseRepoName } from "@/lib/core/forge/repo-name"

/**
 * The settings that Renovate's settings extend. A waiting time often stands
 * there: in Renovate's own presets, or in a file of another repository.
 */

/** Each file is a request to the forge or two. */
const PRESETS_MAX = 10

/** The same as Renovate's `parsePreset`. */
const BUILT_IN =
  /^(?:abandonments|compatibility|config|customManagers|default|docker|global|group|helpers|mergeConfidence|monorepo|npm|packages|preview|regexManagers|replacements|schedule|security|workarounds)?:/
/** Those of them that ask an update to have an age, all of three days. */
const WITH_AGE =
  /^(?:config:best-practices|security:minimumReleaseAge\w*|(?:npm|default)?:unpublishSafe)$/
const IN_FOLDER =
  /^([\w\-. /]+?)\/\/(?:([\w\-./]+)\/)?([\w\-.]+)(?:#([\w\-./]+))?$/
const IN_ROOT = /^([\w\-. /]+)(?::([\w\-.+/]+))?(?:#([\w\-./]+))?$/

const KEY = /\bextends["']?\s*:\s*/g
const VALUE = /^(?:\[[^\]]*\]|"[^"\n]*"|'[^'\n]*')/
const PARTS = /"([^"\n]*)"|'([^'\n]*)'|\/\/.*|\/\*[^]*?\*\//g

/** What these settings extend. Null: that is not understood. */
export function extendedBy(config: string): string[] | null {
  const names: string[] = []
  for (const { index, 0: key } of config.matchAll(KEY)) {
    const [value] = VALUE.exec(config.slice(index + key.length)) ?? []
    if (value === undefined) return null
    const rest = value.replace(PARTS, (_, double?: string, single?: string) => {
      const name = double ?? single
      if (name !== undefined) names.push(name.trim())
      return ""
    })
    if (/[^\s,[\]]/.test(rest)) return null
  }
  return names
}

export type PresetFile = {
  repo: RepoName
  ref: string
  /** The first one that is there counts. */
  paths: string[]
}

/** Where a preset is. A text: what it says. Null: Kaido cannot read it. */
export function presetAt(
  preset: string,
  own: RepoName,
): PresetFile | string | null {
  const name = preset.replace(/\(.*$/s, "")
  if (BUILT_IN.test(name)) {
    return WITH_AGE.test(name) ? '"minimumReleaseAge": "3 days"' : ""
  }
  const [, source, at] = /^(?:(github|local)>)?([^>]+)$/.exec(name) ?? []
  // Without a source and a folder it is a package.
  if (!at || (!source && !/^[^@./][^/]*\//.test(at)) || at.includes("://")) {
    return null
  }
  const [, folder, inFolder, file, tag] = IN_FOLDER.exec(at) ?? []
  const [, root, inRoot, rootTag] = folder ? [] : (IN_ROOT.exec(at) ?? [])
  const repo = parseRepoName(folder ?? root ?? "")
  if (!repo) return null
  // What follows a slash is a part of that file.
  const base = file ?? inRoot?.split("/")[0] ?? "default"
  const files =
    base === "default"
      ? ["default.json", "renovate.json"]
      : [/\.json[5c]?$/.test(base) ? base : `${base}.json`]
  return {
    repo: repo.toLowerCase() === own.toLowerCase() ? own : repo,
    ref: tag ?? rootTag ?? "HEAD",
    paths: files.map((one) => (inFolder ? `${inFolder}/${one}` : one)),
  }
}

/**
 * These settings with all that they extend. Null: some of it cannot be read. It
 * fails only where the forge does not answer.
 */
export async function withPresets(
  forge: ForgeAdapter,
  own: RepoName,
  configs: string[],
): Promise<Result<{ configs: string[] | null }, CompareErrorCode>> {
  const all = [...configs]
  const seen = new Set<string>()
  let files = 0
  // It grows while it is read: a preset can extend others.
  for (const config of all) {
    const names = extendedBy(config)
    if (!names) return ok({ configs: null })
    for (const name of names) {
      if (seen.has(name)) continue
      seen.add(name)
      const at = presetAt(name, own)
      if (typeof at === "string") {
        all.push(at)
        continue
      }
      if (!at || ++files > PRESETS_MAX) return ok({ configs: null })
      const { repo, ref, paths } = at
      const read = await forge.readFiles(repo, { base: ref, head: ref, paths })
      if (!read.ok) {
        return read.code === "UNAVAILABLE" || read.code === "RATE_LIMITED"
          ? read
          : ok({ configs: null })
      }
      const found = paths
        .map((path) => read.files.find((file) => file.path === path))
        .find((file) => file !== undefined)
      if (!found?.complete || found.after === null) {
        return ok({ configs: null })
      }
      all.push(found.after)
    }
  }
  return ok({ configs: all })
}
