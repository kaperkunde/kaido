import { notFound } from "next/navigation"

import { LinkTabs } from "@/components/shared/link-tabs"
import { PageHeader } from "@/components/shared/page-header"
import { paths } from "@/lib/core/urls"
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
