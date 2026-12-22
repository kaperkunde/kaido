import { FormError } from "@kaperkunde/ui/form-status"
import Link from "next/link"

import { listRepositories } from "@/lib/core/actions/forge"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { runQuery } from "@/lib/server/action"
import { forgeCopy } from "@/lib/strings/forge"

import { SyncSwitches } from "./sync-switches"
import { SyncPill } from "./sync-pill"

export type ForgeInputsCardProps = { appId: string }

/** The forge inlet's card on an app's Inputs tab (screen 05). */
export async function ForgeInputsCard({ appId }: ForgeInputsCardProps) {
  // The query checks the app is in the current organization.
  const found = await runQuery(listRepositories, { app: appId })
  if (!found.ok) return <FormError error={found.message} />
  const app = await getDb().app.findUniqueOrThrow({
    where: { id: appId },
    select: { slug: true, pushIssuesToForge: true, pullBotIssues: true },
  })

  return (
    <section className="border-border bg-card rounded-card flex flex-col gap-3 border p-4">
      <h2>{forgeCopy.inputsTitle}</h2>
      <p className="text-muted-foreground">{forgeCopy.inputsIntro}</p>
      {found.repositories.length === 0 ? (
        <Link
          href={paths.app(app.slug, "repositories")}
          className="text-primary inline-flex min-h-11 items-center font-semibold"
        >
          {forgeCopy.connectTitle}
        </Link>
      ) : (
        <>
          <ul className="flex flex-col gap-2">
            {found.repositories.map((repo) => (
              <li
                key={repo.id}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <span className="min-w-0 font-mono text-sm break-all">
                  {repo.fullName}
                </span>
                <SyncPill sync={repo.sync} error={repo.error} />
              </li>
            ))}
          </ul>
          <SyncSwitches
            appId={appId}
            pushIssues={app.pushIssuesToForge}
            pullBotIssues={app.pullBotIssues}
          />
        </>
      )}
    </section>
  )
}
