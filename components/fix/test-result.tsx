import type { ReproResult } from "@/lib/generated/prisma/enums"
import { REPRODUCE } from "@/lib/strings/fix"

import { FixerNote } from "./fixer-words"

/** What came of writing a failing test. The branch and note are a session's. */
export function TestResult({
  result,
  branch,
  note,
}: {
  result: ReproResult
  branch: string | null
  note: string | null
}) {
  return (
    <div className="flex flex-col gap-1">
      <p className="font-semibold">{REPRODUCE.result[result]}</p>
      {branch && (
        <p className="text-sm">
          <span className="text-muted-foreground">{REPRODUCE.branch}: </span>
          <span className="font-mono break-all">{branch}</span>
        </p>
      )}
      <FixerNote note={note} step="reproduce" />
    </div>
  )
}
