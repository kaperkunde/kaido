import { notFound } from "next/navigation"

import { ArchivedApp } from "@/components/admin/remove-app"
import { LinkTabs } from "@/components/shared/link-tabs"
import { PageHeader } from "@/components/shared/page-header"
import { getApp } from "@/lib/core/actions/apps"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { findApp } from "@/lib/server/apps"

export default async function AppLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ app: string }>
}) {
  const app = await findApp((await params).app)
  if (!app) notFound()

  if (app.archivedAt) {
    const found = await runQuery(getApp, { app: app.slug })
    if (!found.ok) notFound()
    return (
      <>
        <PageHeader
          title={app.name}
          back={{ href: paths.apps(), label: "Apps" }}
        />
        <ArchivedApp app={found.app} />
      </>
    )
  }

  return (
    <>
      <PageHeader
        title={app.name}
        back={{ href: paths.apps(), label: "Apps" }}
      />
      <LinkTabs
        label="App"
        tabs={[
          { href: paths.app(app.slug), label: "Settings" },
          {
            href: paths.app(app.slug, "repositories"),
            label: "Repositories",
          },
          { href: paths.app(app.slug, "inputs"), label: "Inputs" },
          { href: paths.app(app.slug, "fix"), label: "Fix setup" },
          { href: paths.app(app.slug, "rules"), label: "Rules" },
          { href: paths.app(app.slug, "keys"), label: "API keys" },
        ]}
      />
      {children}
    </>
  )
}
