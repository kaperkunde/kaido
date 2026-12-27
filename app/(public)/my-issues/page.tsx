import { Card, CardContent } from "@kaperkunde/ui/card"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import type { Metadata } from "next"
import Link from "next/link"
import { redirect } from "next/navigation"

import { headline } from "@/components/public/status-view"
import { EmptyState } from "@/components/shared/empty-state"
import { signOutReporter } from "@/lib/actions/portal"
import { listMyIssues } from "@/lib/core/portal/account"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentReporter } from "@/lib/server/reporter"
import { publicStrings as t } from "@/lib/strings/public"

export const metadata: Metadata = {
  title: t.myIssues,
  robots: { index: false, follow: false },
}

export default async function MyIssuesPage() {
  const reporter = await currentReporter()
  if (!reporter) redirect(paths.signIn())
  const issues = await listMyIssues(getDb(), reporter.email)
  const link = "inline-flex min-h-11 items-center underline"
  return (
    <>
      <div className="text-center">
        <h1>{t.myIssues}</h1>
        <p className="text-muted-foreground break-words">{reporter.email}</p>
      </div>
      {issues.length === 0 ? (
        <EmptyState title={t.myIssuesEmpty} description={t.myIssuesEmptyWhy} />
      ) : (
        <ul className="flex flex-col gap-2">
          {issues.map((issue) => (
            <li key={issue.id}>
              <Link href={issue.path}>
                <Card>
                  <CardContent className="flex min-h-11 flex-col gap-1">
                    <span className="text-muted-foreground text-xs">
                      {issue.app} · {t.issueNumber(issue.number)}
                    </span>
                    <span className="font-semibold wrap-anywhere">
                      {issue.title || t.received}
                    </span>
                    <span className="text-primary text-sm">
                      {headline(issue)}
                    </span>
                  </CardContent>
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-center gap-x-6 text-sm">
        <Link href={paths.home()} className={link}>
          {t.fileNew}
        </Link>
        <Link href={paths.signIn()} className={link}>
          {t.otherAccount}
        </Link>
      </div>
      <form action={signOutReporter} className="flex justify-center">
        <SubmitButton variant="outline" className="min-h-11">
          {t.signOut}
        </SubmitButton>
      </form>
    </>
  )
}
