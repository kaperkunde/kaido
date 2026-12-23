import { describe, expect, it } from "vitest"

import type { ForgeBranchRun } from "@/lib/core/contracts/forge"

import { nextState, QUIET_MS, type CheckState } from "./checks"

const MINUTE = 60_000
const start = Date.parse("2026-12-10T12:00:00Z")
const at = (minutes: number) => new Date(start + minutes * MINUTE)

const run = (
  minute: number,
  state: ForgeBranchRun["state"],
  extra: Partial<ForgeBranchRun> = {},
): ForgeBranchRun => ({
  key: "workflow:1",
  name: "release",
  workflow: true,
  state,
  suiteId: `suite-${minute}`,
  sha: `sha-${minute}`,
  title: `Change ${minute}`,
  pull: minute,
  url: `https://github.test/runs/${minute}`,
  startedAt: at(minute),
  finishedAt: state === "running" ? null : at(minute + 2),
  gone: false,
  ...extra,
})

const next = (
  before: CheckState | null,
  runs: ForgeBranchRun[],
  { missing = [] as string[], now = at(60) } = {},
) => nextState(before, runs, { missing: new Set(missing), now })

const failing = next(null, [run(1, "failed")])!

describe("the state of a workflow on a main branch", () => {
  it("is what its newest finished run says", () => {
    expect(next(null, [run(1, "failed"), run(5, "passed")])).toMatchObject({
      state: "passing",
      first: null,
      latest: { sha: "sha-5" },
    })
    expect(next(null, [run(5, "failed"), run(1, "passed")])).toMatchObject({
      state: "failing",
      latest: { sha: "sha-5" },
    })
  })

  it("fails since the first failure after it last passed", () => {
    const runs = [1, 3, 5, 7].map((minute) =>
      run(minute, minute === 1 ? "passed" : "failed"),
    )
    expect(next(null, runs)?.first?.sha).toBe("sha-3")
    // The first one has left the newest commits, and is remembered.
    const later = next(next(null, runs), [run(7, "failed"), run(9, "failed")])
    expect(later?.first?.sha).toBe("sha-3")
    expect(later?.latest.sha).toBe("sha-9")
  })

  it("counts a new streak from its own start", () => {
    expect(
      next(failing, [run(1, "failed"), run(3, "passed"), run(5, "failed")])
        ?.first?.sha,
    ).toBe("sha-5")
  })

  it("keeps failing when nothing newer ran", () => {
    expect(next(failing, [])).toMatchObject({ state: "failing" })
    expect(next(failing, [], { now: at(60 * 24 * 90) })).not.toBeNull()
  })

  it("does not take cancelled and skipped runs for an answer", () => {
    expect(next(failing, [run(5, "ignored")])).toMatchObject({
      state: "failing",
      latest: { sha: "sha-1" },
    })
    expect(next(null, [run(5, "ignored")])).toBeNull()
  })

  it("keeps its state while a newer run is under way", () => {
    expect(next(failing, [run(1, "failed"), run(5, "running")])).toMatchObject({
      state: "failing",
      running: true,
    })
    expect(next(null, [run(5, "running")])).toMatchObject({ state: "running" })
  })

  it("follows a re-run of the same run", () => {
    const rerun = { suiteId: "suite-1", sha: "sha-1" }
    expect(next(failing, [run(1, "running", rerun)])).toMatchObject({
      state: "failing",
      running: true,
    })
    expect(
      next(failing, [run(1, "passed", { ...rerun, finishedAt: at(40) })]),
    ).toMatchObject({ state: "passing", first: null })
  })

  it("drops a workflow that was deleted or turned off, or whose run is gone", () => {
    expect(next(failing, [run(1, "failed", { gone: true })])).toBeNull()
    expect(next(failing, [], { missing: ["suite-1"] })).toBeNull()
  })

  it("drops a check without a workflow once it is long quiet", () => {
    const check = { ...failing, workflow: false }
    expect(next(check, [])).not.toBeNull()
    expect(next(check, [], { now: new Date(start + QUIET_MS * 2) })).toBeNull()
  })

  it("fails when one of two jobs with the same name does", () => {
    const job = { key: "check:build", workflow: false, sha: "same" }
    expect(
      next(null, [
        run(1, "failed", job),
        run(1, "passed", { ...job, startedAt: new Date(start + 70_000) }),
      ]),
    ).toMatchObject({ state: "failing" })
  })

  it("keeps only https links and plain words", () => {
    expect(
      next(null, [
        run(1, "failed", { url: "javascript:alert(1)", title: "a\u202Eb\nc" }),
      ])?.latest,
    ).toMatchObject({
      url: null,
      title: expect.not.stringMatching(/[\u202E\n]/),
    })
  })
})
