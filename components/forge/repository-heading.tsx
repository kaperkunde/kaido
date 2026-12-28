import { Pill } from "@/components/shared/pill"
import { paths } from "@/lib/core/urls"
import { SETUP } from "@/lib/strings/fix"
import { forgeCopy, forgeNames } from "@/lib/strings/forge"

import { ImportNote } from "./import-note"
import { SyncPill } from "./sync-pill"

/** A repository's name, host, fixing and sync state. */
export function RepositoryHeading({
  repo,
}: {
  repo: {
    id: string
    fullName: string
    overtaken: { main: string; branches: string[] } | null
    url: string | null
    provider: keyof typeof forgeNames
    fixing: boolean
    fixingAvailable: boolean
    sync: keyof typeof forgeCopy.sync
    error: string | null
    importing: boolean
    importError: string | null
  }
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="font-semibold break-all">
          {repo.url ? (
            <a
              href={repo.url}
              target="_blank"
              rel="noreferrer noopener"
              className="hover:underline"
            >
              {repo.fullName}
            </a>
          ) : (
            repo.fullName
          )}
        </p>
        <p className="text-muted-foreground text-sm">
          {forgeNames[repo.provider]}
        </p>
      </div>
      <div className="flex flex-wrap items-start gap-2">
        <Pill tone={repo.fixing ? "success" : "neutral"}>
          {!repo.fixingAvailable
            ? forgeCopy.noFixing
            : repo.fixing
              ? forgeCopy.fixingOn
              : forgeCopy.fixingOff}
        </Pill>
        <SyncPill sync={repo.sync} error={repo.error} />
      </div>
      {repo.overtaken && (
        <p className="text-warning w-full text-sm wrap-anywhere">
          {SETUP.overtaken(repo.overtaken.branches, repo.overtaken.main)}{" "}
          {/* A full load, so that the setup opens on this page too. */}
          <a
            href={paths.fixSetup(repo.id)}
            className="inline-flex min-h-11 items-center underline"
          >
            {SETUP.openSetup}
          </a>
        </p>
      )}
      <ImportNote importing={repo.importing} error={repo.importError} />
    </div>
  )
}
