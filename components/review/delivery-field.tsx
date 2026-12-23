"use client"

import { Select } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useId } from "react"

import type { Decision, Delivery } from "@/lib/core/contracts/verdict"
import { DELIVERY } from "@/lib/strings/fix"

import { TARGET } from "./target"

export type FixRepo = {
  id: string
  fullName: string
  private: boolean | null
  /** Null where a verdict has no say in how a fix lands. */
  delivery: { default: Delivery; targetBranch: string } | null
}

/** How a fix on this repository would land, going by a suggestion. */
export function landsAs(
  repo: FixRepo | undefined,
  suggested?: Decision | null,
): Delivery | null {
  if (!repo?.delivery) return null
  const picked =
    suggested?.kind === "fix" && suggested.repoId === repo.id
      ? suggested.delivery
      : undefined
  return picked ?? repo.delivery.default
}

export function DeliveryField({
  repo,
  value,
  onChange,
  byRules,
}: {
  repo: FixRepo & { delivery: NonNullable<FixRepo["delivery"]> }
  value: Delivery
  onChange: (value: Delivery) => void
  byRules: boolean
}) {
  const id = useId()
  return (
    <Field
      label={DELIVERY.title}
      htmlFor={id}
      hint={byRules ? DELIVERY.chosenByRules : undefined}
    >
      <Select
        id={id}
        className={TARGET}
        value={value}
        onChange={(event) => onChange(event.target.value as Delivery)}
      >
        <option value="pr">{DELIVERY.pr}</option>
        <option value="merge_dev">
          {DELIVERY.merge(repo.delivery.targetBranch)}
        </option>
      </Select>
    </Field>
  )
}

export const choosable = (
  repo: FixRepo | undefined,
): repo is FixRepo & { delivery: NonNullable<FixRepo["delivery"]> } =>
  Boolean(repo?.delivery)
