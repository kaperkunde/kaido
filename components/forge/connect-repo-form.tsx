import { Placeholder } from "@/components/shared/placeholder"

export type ConnectRepoFormProps = {
  appId: string
  /** Where to go once connected; stays on the page when left out. */
  returnTo?: string
}

/** Connects a repository to an app (wizard 03c, app Repositories). */
// TODO(seam:forge)
export function ConnectRepoForm(_props: ConnectRepoFormProps) {
  return <Placeholder label="Connecting a repository" />
}
