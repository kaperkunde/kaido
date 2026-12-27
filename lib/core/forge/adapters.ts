import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeAdapter, RepoName } from "@/lib/core/contracts/forge"
import { overrides } from "@/lib/core/overrides"
import { secretBox } from "@/lib/core/security/secrets"
import type { Db } from "@/lib/db"
import type { ForgeConnection } from "@/lib/generated/prisma/client"
import { forgeErrors } from "@/lib/strings/forge"

import { forgejoAdapter, forgejoClient } from "./forgejo/adapter"
import { githubAdapter } from "./github/adapter"
import {
  githubHost,
  installationToken,
  missingPermissions,
  readGithubGrant,
  workflowToken,
} from "./github/app"

/** The adapter a connection signs in with. */
export async function adapterFor(
  db: Db,
  connection: ForgeConnection,
): Promise<Result<{ forge: ForgeAdapter }>> {
  if (overrides.forge) return ok({ forge: overrides.forge })

  if (connection.provider === "forgejo") {
    if (!connection.baseUrl || !connection.tokenBox) {
      return fail("UNAVAILABLE", forgeErrors.noConnection)
    }
    const token = secretBox(`forge-token:${connection.id}`).open(
      connection.tokenBox,
    )
    return ok({
      forge: forgejoAdapter(forgejoClient(connection.baseUrl, token)),
    })
  }

  const app = await db.githubApp.findUnique({ where: { id: "install" } })
  const { installationId } = connection
  if (!app || !installationId) return fail("UNAVAILABLE", forgeErrors.noApp)
  const host = githubHost(app.htmlUrl)
  const client = {
    name: "GitHub",
    base: host.api,
    userGiven: host.userGiven,
    authorization: async () => {
      const result = await installationToken(app, installationId)
      return result.ok ? ok({ value: `Bearer ${result.token.token}` }) : result
    },
  }
  return ok({
    forge: githubAdapter({
      client,
      readGrant: () => readGithubGrant(app, installationId),
      withWorkflows: async (repo) => {
        const result = await workflowToken(
          app,
          installationId,
          repo.split("/")[1] ?? "",
        )
        if (!result.ok) return result
        const { token } = result
        return ok({
          client: token
            ? {
                ...client,
                authorization: async () => ok({ value: `Bearer ${token}` }),
              }
            : null,
        })
      },
      missing: async () => {
        const result = await installationToken(app, installationId, {
          fresh: true,
        })
        return result.ok
          ? ok({ missing: missingPermissions(result.token.permissions) })
          : result
      },
    }),
  })
}

/** The adapter for a linked repository, signed in, and the repository's name. */
export async function forgeFor(
  db: Db,
  repoId: string,
): Promise<Result<{ forge: ForgeAdapter; repo: RepoName }>> {
  const repo = await db.repo.findUnique({
    where: { id: repoId },
    include: { connection: true },
  })
  if (!repo) return fail("NOT_FOUND", forgeErrors.noRepo)
  const found = await adapterFor(db, repo.connection)
  return found.ok ? ok({ forge: found.forge, repo: repo.fullName }) : found
}
