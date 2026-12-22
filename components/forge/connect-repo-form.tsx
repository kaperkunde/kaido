import { FormError } from "@kaperkunde/ui/form-status"

import { listForgeConnections } from "@/lib/core/actions/forge"
import { runQuery } from "@/lib/server/action"

import { ConnectRepoFields } from "./connect-repo-fields"

export type ConnectRepoFormProps = {
  appId: string
  /** Where to go once connected; stays on the page when left out. */
  returnTo?: string
}

/** Connects a repository to an app (wizard 03c, app Repositories). */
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
