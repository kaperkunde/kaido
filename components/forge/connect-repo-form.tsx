import { FormError } from "@kaperkunde/ui/form-status"

import { listForgeConnections } from "@/lib/core/actions/forge"
import { runQuery } from "@/lib/server/action"

import { ConnectRepoFields } from "./connect-repo-fields"

export type ConnectRepoFormProps = {
  /** The app that uses what is added; none on the Repositories page. */
  appId?: string
  /** Where to go once connected; stays on the page when left out. */
  returnTo?: string
}

/** Adds a repository (wizard 03c, Repositories, an app's Repositories tab). */
export async function ConnectRepoForm(props: ConnectRepoFormProps) {
  const found = await runQuery(listForgeConnections, {})
  if (!found.ok) return <FormError error={found.message} />
  return (
    <ConnectRepoFields
      {...props}
      githubApp={found.githubApp !== null}
      urlProblem={found.urlProblem}
      connections={found.connections}
      installations={found.installations}
    />
  )
}
