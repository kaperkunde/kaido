"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { exportIssuesCsvAction } from "@/lib/actions/review"
import { UI } from "@/lib/strings/review"

export function ExportButton({
  filter,
}: {
  filter: Parameters<typeof exportIssuesCsvAction>[0]
}) {
  const { pending, error, run } = useRun()

  function download({ filename, csv }: { filename: string; csv: string }) {
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }))
    const link = document.createElement("a")
    link.href = url
    link.download = filename
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div>
      <Button
        variant="outline"
        className={TARGET}
        disabled={pending}
        onClick={() => run(() => exportIssuesCsvAction(filter), download)}
      >
        {UI.exportCsv}
      </Button>
      <FormError error={error} />
    </div>
  )
}
