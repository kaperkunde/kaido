import type { ForgeAdapter, RepoName } from "@/lib/core/contracts/forge"
import { absolute, paths } from "@/lib/core/urls"

/**
 * Whether a session will have the tools of `lib/core/session-mcp.ts`. Only the
 * repository's own `.mcp.json` brings them, so a task names them only where
 * that file does: a session that is told of tools it lacks goes looking for
 * them. Not known counts as no, since it can say everything in words.
 */

const FILE = ".mcp.json"

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

/** Untrusted text: it decides nothing but which words a task has. */
function namesTools(text: string): boolean {
  let config: unknown
  try {
    config = JSON.parse(text)
  } catch {
    return false
  }
  const servers = isObject(config) ? config.mcpServers : null
  const own = absolute(paths.sessionMcp())
  return (
    isObject(servers) &&
    Object.values(servers).some(
      (server) =>
        isObject(server) &&
        typeof server.url === "string" &&
        server.url.replace(/\/$/, "") === own,
    )
  )
}

export async function hasSessionTools(
  linked: { forge: ForgeAdapter; repo: RepoName },
  { branch, reads }: { branch: string; reads: number },
): Promise<boolean> {
  // One with several repositories does not load the file.
  if (reads > 0) return false
  const read = await linked.forge.readFiles(linked.repo, {
    base: branch,
    head: branch,
    paths: [FILE],
  })
  const text = read.ok && read.files.find(({ path }) => path === FILE)?.after
  return text ? namesTools(text) : false
}
