import { Card, CardContent } from "@kaperkunde/ui/card"

import { RuleHistory } from "@/components/rules/rule-history-of"
import { getFixSetup } from "@/lib/core/actions/fix"
import { runQuery } from "@/lib/server/action"
import { SETUP } from "@/lib/strings/fix"
import { forgeCopy } from "@/lib/strings/forge"

import { FixRepoForm } from "./fix-repo-form"
import { FixerLine } from "./fixer-line"

export type FixSetupFormProps = {
  appId?: string
  /** One repository; the first of the app when left out. */
  repoId?: string
  returnTo?: string
  /** Opens the protected paths (`paths.workflowSwitch`). */
  openPaths?: boolean
}

/** How a repository's fixes run (wizard 03e, app Fix setup). */
export async function FixSetupForm({
  appId,
  repoId,
  returnTo,
  openPaths,
}: FixSetupFormProps) {
  const setup = await runQuery(getFixSetup, { appId, repoId })
  if (!setup.ok) return <p role="alert">{setup.message}</p>
  const repo = setup.repos[0]
  if (!repo) return <p className="text-muted-foreground">{SETUP.noRepo}</p>

  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <div className="min-w-0">
          <h2 className="break-all">{repo.fullName}</h2>
          {repo.apps.length > 1 && (
            <p className="text-muted-foreground text-sm">
              {forgeCopy.sharedFix(repo.apps.join(", "))}
            </p>
          )}
          <p className="font-medium">{SETUP.fixer}</p>
          <p className="text-muted-foreground text-sm">{SETUP.fixerHint}</p>
          <FixerLine fixer={setup.fixer} />
        </div>
        {repo.supported ? (
          <FixRepoForm
            repo={repo}
            openPaths={openPaths}
            returnTo={
              returnTo?.startsWith("/") && !returnTo.startsWith("//")
                ? returnTo
                : undefined
            }
          />
        ) : (
          <p className="text-muted-foreground">{repo.reason}</p>
        )}
        {repo.supported && <RuleHistory repoId={repo.id} />}
      </CardContent>
    </Card>
  )
}
