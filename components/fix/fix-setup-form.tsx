import { Placeholder } from "@/components/shared/placeholder"

export type FixSetupFormProps = {
  appId: string
  /** One repository; the first of the app when left out. */
  repoId?: string
  returnTo?: string
}

/** How a repository's fixes run (wizard 03e, app Fix setup). */
// TODO(seam:fixer)
export function FixSetupForm(_props: FixSetupFormProps) {
  return <Placeholder label="Fix setup" />
}
