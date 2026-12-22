"use client"

import { cn } from "@kaperkunde/ui/cn"
import { SegmentedControl } from "@kaperkunde/ui/segmented-control"
import { useState, type ReactNode } from "react"

import { UI } from "@/lib/strings/review"

type Section = "reports" | "activity" | "runs"

/** Tabs on a phone (board G); all three on a wide screen. */
export function DetailSections({
  reports,
  activity,
  runs,
}: Record<Section, ReactNode>) {
  const [shown, setShown] = useState<Section>("reports")
  const show = (section: Section) =>
    cn("flex min-w-0 flex-col gap-3", shown !== section && "max-md:hidden")

  return (
    <>
      <SegmentedControl
        legend={UI.issues}
        value={shown}
        onValueChange={setShown}
        className="md:hidden [&_label]:min-h-11"
        options={[
          { value: "reports", label: UI.reportsTitle },
          { value: "activity", label: UI.activity },
          { value: "runs", label: UI.runs },
        ]}
      />
      <div className="grid items-start gap-4 lg:grid-cols-[3fr_2fr]">
        <div className="flex min-w-0 flex-col gap-4">
          <div className={show("reports")}>{reports}</div>
          <div className={show("activity")}>{activity}</div>
        </div>
        <div className={show("runs")}>{runs}</div>
      </div>
    </>
  )
}
