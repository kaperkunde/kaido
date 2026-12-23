"use client"

import { Button } from "@kaperkunde/ui/button"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { useState } from "react"

import { READS_MAX } from "@/lib/core/contracts/reads"
import type { Reads } from "@/lib/core/contracts/verdict"
import type { ReadOption } from "@/lib/core/repos/reads"
import { READS } from "@/lib/strings/reads"

export type SuggestedRead = {
  repo: string
  why: string | null
  private: boolean | null
}

/** The repository being fixed. */
type Fixed = { fullName: string; private: boolean | null }

/** What a fix reads, as suggested until a person changes it. */
export function useReads(suggested: SuggestedRead[]) {
  const [picked, setPicked] = useState<string[] | null>(null)
  const names = picked ?? suggested.map((read) => read.repo)
  return {
    names,
    set: setPicked,
    /** As a decision takes them, with the reasons of the suggestion. */
    withReasons: (chosen = names): Reads =>
      chosen.map((repo) => {
        const why = suggested.find((read) => read.repo === repo)?.why
        return { repo, ...(why ? { why } : {}) }
      }),
  }
}

/** What is private may leak into a fix that is not. Not known counts as may. */
function Warning({
  reads,
  fixed,
}: {
  reads: Pick<SuggestedRead, "repo" | "private">[]
  fixed?: Fixed
}) {
  const leaks = reads.filter((read) => read.private !== false)
  if (!fixed || fixed.private === true || leaks.length === 0) return null
  return (
    <p className="text-warning text-xs">
      {READS.warning(
        leaks.map((read) => read.repo),
        fixed.fullName,
      )}
    </p>
  )
}

/** Answers a fixer that asks for a repository, by giving it. */
export function GiveButton({
  asks,
  fixed,
  disabled,
  onClick,
}: {
  asks: SuggestedRead[]
  fixed?: Fixed
  disabled: boolean
  onClick: () => void
}) {
  return (
    <div className="flex w-full flex-col items-start gap-1">
      <Warning reads={asks} fixed={fixed} />
      <Button
        size="lg"
        className="h-auto min-h-11 max-w-full px-3 text-sm break-words whitespace-normal"
        disabled={disabled}
        onClick={onClick}
      >
        {READS.give(asks.map((read) => read.repo))}
      </Button>
    </div>
  )
}

/**
 * The repositories a fix reads. With `options` any can be added, folded away;
 * without, only what is suggested shows, and nothing where that is none.
 */
export function ReadsField({
  suggested,
  options,
  fixed,
  value,
  onChange,
}: {
  suggested: SuggestedRead[]
  options?: ReadOption[]
  fixed?: Fixed
  value: string[]
  onChange: (names: string[]) => void
}) {
  const rows = [
    ...suggested.map((read) => ({
      name: read.repo,
      hidden: read.private,
      hint: read.why,
    })),
    ...(options ?? [])
      .filter(
        (option) => !suggested.some((read) => read.repo === option.fullName),
      )
      .map((option) => ({
        name: option.fullName,
        hidden: option.private,
        hint: option.holds || option.apps.join(", "),
      })),
  ].filter((row) => row.name !== fixed?.fullName)
  if (rows.length === 0) return null

  const boxes = rows.map((row) => (
    <label key={row.name} className="flex min-h-11 items-start gap-3 py-2">
      <input
        type="checkbox"
        className="accent-primary mt-1 size-4 shrink-0"
        checked={value.includes(row.name)}
        disabled={value.length >= READS_MAX && !value.includes(row.name)}
        onChange={(event) =>
          onChange(
            event.target.checked
              ? [...value, row.name]
              : value.filter((name) => name !== row.name),
          )
        }
      />
      <span className="min-w-0 text-sm">
        <span className="font-medium break-all">{row.name}</span>
        {row.hidden !== false && (
          <span className="text-muted-foreground">
            {" · "}
            {row.hidden ? READS.private : READS.unknown}
          </span>
        )}
        {/* From the AI issue reviewer or an admin: plain text only. */}
        {row.hint && (
          <span className="text-muted-foreground block text-xs break-words">
            {row.hint}
          </span>
        )}
      </span>
    </label>
  ))
  const warning = (
    <Warning
      fixed={fixed}
      reads={rows
        .filter((row) => value.includes(row.name))
        .map((row) => ({ repo: row.name, private: row.hidden }))}
    />
  )

  return options ? (
    <div className="flex flex-col gap-1">
      <Disclosure
        title={READS.title}
        description={value.join(", ") || READS.none}
      >
        <div className="flex max-h-64 flex-col overflow-y-auto">{boxes}</div>
      </Disclosure>
      {warning}
    </div>
  ) : (
    <fieldset className="flex flex-col">
      <legend className="text-xs font-semibold">{READS.title}</legend>
      {boxes}
      {warning}
    </fieldset>
  )
}
