import { notFound } from "next/navigation"

import { FixSetupForm } from "@/components/fix/fix-setup-form"
import { ReadReposCard } from "@/components/fix/read-repos-card"
import { AppToolsCard } from "@/components/pcp/app-tools-card"
import { getFixSetup } from "@/lib/core/actions/fix"
import { runQuery } from "@/lib/server/action"
import { findApp } from "@/lib/server/apps"
import { SETUP } from "@/lib/strings/fix"

export const dynamic = "force-dynamic"

export default async function FixSetupPage({
  params,
}: {
  params: Promise<{ app: string }>
}) {
  const app = await findApp((await params).app)
  if (!app) notFound()
  const setup = await runQuery(getFixSetup, { appId: app.id })
  const repos = setup.ok ? setup.repos : []

  return (
    <>
      <p className="bg-accent text-accent-foreground rounded-lg px-3 py-2 text-sm">
        {SETUP.intro}
      </p>
      {repos.length === 0 ? (
        <p className="text-muted-foreground">{SETUP.noRepo}</p>
      ) : (
        repos.map((repo) => (
          <FixSetupForm key={repo.id} appId={app.id} repoId={repo.id} />
        ))
      )}
      {repos.some((repo) => repo.supported) && <ReadReposCard app={app.slug} />}
      {repos.some((repo) => repo.supported) && <AppToolsCard app={app.slug} />}
    </>
  )
}
