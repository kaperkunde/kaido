import Link from "next/link"

import { NoOrganization } from "@/components/issues/parts"
import { PageHeader } from "@/components/shared/page-header"
import { KaidoProblemForm } from "@/components/trust/new-request-form"
import { kaidoHome } from "@/lib/core/trust/kaido"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { UI } from "@/lib/strings/review"
import { kaidoCopy, requestCopy } from "@/lib/strings/trust"

/** Opening this makes nothing: the app comes with the first report. */
export default async function ReportKaidoPage() {
  const admin = await requireAdmin()
  const [home, org] = await Promise.all([kaidoHome(getDb()), currentOrg(admin)])
  return (
    <>
      <PageHeader
        back={{ href: paths.issues(), label: UI.issues }}
        title={kaidoCopy.title}
        description={
          home &&
          kaidoCopy.lead(home.app?.name ?? kaidoCopy.appName, home.org.name)
        }
      />
      {home ? (
        <>
          <KaidoProblemForm />
          <p className="text-muted-foreground max-w-2xl text-sm">
            {home.fixing ? requestCopy.lead : kaidoCopy.fork}{" "}
            {!home.fixing && home.app && home.org.id === org?.id && (
              <Link
                href={paths.app(home.app.slug, "repositories")}
                className="text-primary inline-flex min-h-11 items-center font-medium hover:underline md:min-h-0"
              >
                {kaidoCopy.connect}
              </Link>
            )}
          </p>
        </>
      ) : (
        <NoOrganization />
      )}
    </>
  )
}
