import { LOGS_KEPT_DAYS } from "@/lib/core/intake/log-limits"
import { paths } from "@/lib/core/urls"
import { LOGS, sizeOf } from "@/lib/strings/logs"

const LINK =
  "inline-flex min-h-11 items-center text-sm font-medium hover:underline md:min-h-8"

/** The log files that came with a report, to open or download. */
export function ReportLogs({
  logs,
}: {
  logs: { id: string; name: string; bytes: number }[]
}) {
  if (logs.length === 0) return null
  return (
    <div className="border-border border-t pt-2">
      <ul className="flex flex-col">
        {logs.map(({ id, name, bytes }) => (
          <li key={id} className="flex items-center gap-3">
            {/* A name is the app's words: plain text only. */}
            <a
              href={paths.reportLog(id)}
              target="_blank"
              rel="noreferrer"
              className={`${LINK} text-primary min-w-0`}
            >
              <span className="truncate">{name}</span>
            </a>
            <span className="text-muted-foreground shrink-0 text-xs">
              {sizeOf(bytes)}
            </span>
            <a
              href={paths.reportLog(id, true)}
              aria-label={`${LOGS.download} ${name}`}
              className={`${LINK} text-primary ml-auto shrink-0`}
            >
              {LOGS.download}
            </a>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground text-xs">
        {LOGS.kept(LOGS_KEPT_DAYS)}
      </p>
    </div>
  )
}
