import { oneLine } from "@/lib/core/fix/claude-sessions"

type Counted = { failed: number; ran: number }
type Seen = { with: Counted; without: Counted }
const inRuns = ({ failed, ran }: Counted) =>
  `${failed} of ${ran} ${ran === 1 ? "run" : "runs"}`

/** Merges that are tested together. */

const numbers = (list: number[]) => list.map((n) => `#${n}`).join(", ")
const named = (names: string[]) => oneLine(names.join(", "), 300)
const others = (list: number[]) =>
  list.length ? ` together with ${numbers(list)}` : ""

export const BATCH = {
  /** On a card: what it waits for. */
  waiting: "Ready. Waits for its turn to be tested and merged",
  redBase: (base: string) =>
    `Its slow checks could not pass on ${base} as it is. It is tested again once ${base} has changed`,
  testing: (list: number[]) => `Being tested${others(list)}. Then it merges`,
  queued: (list: number[]) =>
    `Waits for a free machine to be tested${others(list)}. Then it merges`,
  splitting: (list: number[]) =>
    `A test together with others failed, so it is tested again${others(list)}. Then it merges`,
  takeOut: "Take out of the batch",
  stop: "Stop the batch",
  stopConfirm: (list: number[]) =>
    `Stop testing ${numbers(list)}? None of them merges until you ask again.`,

  /** In a run's timeline, and how it ends. */
  joined: "Waits for its slow checks in a batch",
  landed: (list: number[]) =>
    list.length > 1
      ? `Tested and merged together: ${numbers(list)}`
      : "Tested on the newest code and merged",
  /** `by`: PULL_RUN.by, which starts with "by". */
  takenOut: (by: string) => `Taken out of the batch ${by}.`,
  stoppedBy: (by: string) => `The batch was stopped ${by}.`,
  never: (names: string[], branch: string) =>
    `${named(names)} did not run on ${branch}, so it is not known whether this works. Look at the workflow and the names in the fix setup.`,
  noMachine:
    "No machine picked the tests of its batch up in 3 days. Look at what runs them.",
  cancelled:
    "The tests of its batch were cancelled three times before they were done. Look at what cancels them.",
  trialCancelled:
    "The checks were cancelled before they were done, so the trial saw nothing. Run it again.",
  timedOut: (names: string[], minutes: number) =>
    `${named(names)} did not finish in ${minutes} minutes in its batch.`,
  /** How often a check failed in the tests of its batch. */
  seen: (seen: Seen) =>
    `failed in ${inRuns(seen.with)} with this change${seen.without.ran > 0 ? `, and in ${inRuns(seen.without)} without it` : ""}`,
  /** For a person: after why it does not merge. */
  failedThere: (checks: { name: string; seen?: Seen }[]) =>
    `In its batch: ${oneLine(
      checks
        .map(({ name, seen }) => {
          const often = seen && BATCH.seen(seen)
          return `${oneLine(name, 100)} ${often ?? "failed"}`
        })
        .join("; "),
      500,
    )}.`,
  refused: (base: string) =>
    `It passed, but GitHub did not let Kaido move ${base} to the tested commit. A branch rule can be in the way: batches need to push to ${base}.`,
  keepsMoving: (base: string) =>
    `It passed, but ${base} moved each time before it could be merged. Ask again when less is merged there.`,
  notBuilt: (why: string) => `It could not be added to a batch. ${why}`,

  /** In a batch's timeline. */
  tests: (list: number[], base: string) =>
    `Tests ${numbers(list)} on the newest ${base}`,
  testsBase: (base: string) => `Tests ${base} alone`,
  moved: (base: string) => `${base} has moved: built again`,
  cut: "The tests were cancelled before they were done: queued again",
  changed: "Something in it changed: built again",
  failed: (names: string[]) => `Failed: ${named(names)}`,
  tested: "Test over",
  again: "Failed alone: tested once more",
  passedOnce: "Passed, but kept failing before: tested once more",
  keptFailing: (names: string[]) =>
    `Failed again and again before, and passed only once without it: ${named(names)}`,
  split: "Failed: each half is tested by itself",
  baseFails: (base: string) => `The same fails on ${base} alone`,
  blamed: (number: number) => `#${number} fails`,
  empty: "Nothing is left in it",
  turnedOff: "Batching was turned off",
  message: (number: number) => `Merge pull request #${number}`,
  baseMessage: "Test this branch alone",

  /** Trials. */
  trialMessage: "Try the slow checks on a batch branch",
  trialRan: (names: string[]) => `${named(names)} ran on a batch branch.`,

  noBatch: "It is in no batch.",
  notFound: "That batch does not exist or is over.",
  landing: "It is being merged right now.",
  noNames: "Save the names of the slow checks first.",
  trialRuns: "A trial is running already.",
  busy: "Batches are being tested. Try again when they are done.",
  unproven: (names: string[]) =>
    `Kaido has not seen these run on a batch branch: ${named(names)}. Add the lines to the workflow and run the trial first.`,
  needNames:
    "Name the slow checks first: without them a batch has nothing to test.",
  offFirst: "Turn batching off before you change the slow checks.",
  github: "Batches need GitHub.",
}

export const BATCH_SETUP = {
  title: "Test merges together",
  now: (on: boolean, max: number) => (on ? `On · up to ${max}` : "Off"),
  on: "Test merges together",
  onHint:
    "Pull requests that are ready go through the slow checks as one batch. When it fails, it is split until the one that fails is found.",
  max: "Largest batch",
  slow: "Slow checks",
  slowHint:
    "Comma separated, as GitHub shows them. They run on a batch and not on each pull request. One that was skipped never counts as passed, even when this is off.",
  steps:
    "Before you turn it on: save the names, add these lines to the workflows with the slow and the required checks, merge that, and run the trial.",
  trial: "Run the trial",
  trialHint:
    "Kaido makes a branch, looks whether the slow checks start on it, and removes it. Nothing is merged.",
  trialRuns: "The trial is running.",
  proven: "The trial saw the slow checks run.",
}
