import { RelativeTime } from "@/components/shared/relative-time"
import { PULLS } from "@/lib/strings/pulls"

/** What the list may be missing, said plainly. */
export function PullNotices({
  unreadable,
  notReadYet = [],
  truncated = [],
}: {
  unreadable: { repo: string; message: string; readAt: string | null }[]
  notReadYet?: string[]
  truncated?: string[]
}) {
  if (!unreadable.length && !notReadYet.length && !truncated.length) {
    return null
  }
  return (
    <ul className="bg-warning-soft text-warning rounded-card flex flex-col gap-1 px-4 py-3 wrap-anywhere">
      {unreadable.map((row) => (
        <li key={row.repo}>
          {PULLS.couldNotRead(row.repo, row.message)}
          {row.readAt && (
            <>
              {" "}
              {PULLS.showingFrom} <RelativeTime date={row.readAt} />.
            </>
          )}
        </li>
      ))}
      {notReadYet.length > 0 && <li>{PULLS.notReadYet(notReadYet.length)}</li>}
      {truncated.map((repo) => (
        <li key={repo}>{PULLS.truncated(repo)}</li>
      ))}
    </ul>
  )
}
