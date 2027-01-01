import { LinkTabs } from "@/components/shared/link-tabs"
import { paths } from "@/lib/core/urls"
import { LEFT_BRANCHES } from "@/lib/strings/branches"
import { MAIN } from "@/lib/strings/main"
import { PULLS } from "@/lib/strings/pulls"

export default function PullRequestsLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <>
      <LinkTabs
        label={MAIN.tabs}
        tabs={[
          { href: paths.pullRequests(), label: PULLS.title },
          { href: paths.mainBranches(), label: MAIN.title },
          { href: paths.leftBranches(), label: LEFT_BRANCHES.title },
        ]}
      />
      {children}
    </>
  )
}
