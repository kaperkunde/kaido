import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
import type { SeenInBatch } from "@/lib/core/fix/failures"
import type { Db } from "@/lib/db"
import type { MergeBatch } from "@/lib/generated/prisma/client"

import type { Member } from "./store"

/**
 * What every test said while a batch was split down to one change. The last
 * test alone can fail by chance in another way than the change does.
 */

/** One test of one commit, as the batch's timeline keeps it. */
export type Tested = {
  sha: string
  /** The base branch's commit it was built on. */
  base: string
  /** Empty: the base branch alone. */
  members: Member[]
  /** Not those that fail on the base branch's own commit too. */
  failed: Pick<ForgeCheckRun, "name" | "url" | "suiteId">[]
  passed: string[]
}

export type SeenRun = ForgeCheckRun & { seen?: SeenInBatch }

type Entry = { at: string; tested?: Tested }

export const testedIn = ({ timeline }: Pick<MergeBatch, "timeline">) =>
  (Array.isArray(timeline) ? (timeline as unknown as Entry[]) : []).flatMap(
    ({ at, tested }) => (tested ? [{ at, ...tested }] : []),
  )

/** The names that passed: none of its runs is anything else. */
export const passedOf = (runs: ForgeCheckRun[]): string[] => {
  const live = runs.filter(({ skipped }) => !skipped)
  return [...new Set(live.map(({ name }) => name))].filter((name) =>
    live.every((run) => run.name !== name || run.state === "passed"),
  )
}

/** The tests of the batch it came from and of all its parts, oldest first. */
export async function testsAround(
  db: Db,
  batch: MergeBatch,
): Promise<Tested[]> {
  let first = await db.mergeBatch.findUniqueOrThrow({ where: { id: batch.id } })
  while (first.parentId) {
    const parent = await db.mergeBatch.findUnique({
      where: { id: first.parentId },
    })
    if (!parent) break
    first = parent
  }
  const all: MergeBatch[] = []
  for (let level = [first]; level.length > 0;) {
    all.push(...level)
    level = await db.mergeBatch.findMany({
      where: { parentId: { in: level.map(({ id }) => id) } },
    })
  }
  return all.flatMap(testedIn).sort((a, b) => a.at.localeCompare(b.at))
}

/**
 * Every check that failed with this change, the one that repeats first. It
 * repeats when it failed at least twice, once with the change alone, and never
 * without it. For that only tests on the same code count: `base`, and what it
 * was before parts of this batch landed there.
 */
export function failedWith(
  tests: Tested[],
  { number, head }: Member,
  base: string,
): SeenRun[] {
  const bases = new Set([base])
  for (const test of tests.toReversed()) {
    if (test.failed.length === 0 && bases.has(test.sha)) bases.add(test.base)
  }
  const isIn = ({ members }: Tested) =>
    members.some((one) => one.number === number && one.head === head)
  const having = tests.filter(isIn)
  const without = tests.filter((test) => !isIn(test))
  const near = (test: Tested) => bases.has(test.base)
  const failedIn = (name: string) => (test: Tested) =>
    test.failed.some((run) => run.name === name)
  const count = (list: Tested[], name: string) => {
    const failed = list.filter(failedIn(name)).length
    const passed = list.filter((test) => test.passed.includes(name)).length
    return { failed, ran: failed + passed }
  }
  const names = new Set(
    having.toReversed().flatMap(({ failed }) => failed.map(({ name }) => name)),
  )
  return [...names]
    .map((name) => {
      const runs = having
        .toReversed()
        .flatMap(({ failed }) => failed.filter((run) => run.name === name))
      const newest = runs[0]!
      const failures = having.filter(near).filter(failedIn(name))
      const links = runs.flatMap(({ url }) => url ?? [])
      return {
        name,
        url: newest.url,
        suiteId: newest.suiteId ?? null,
        state: "failed" as const,
        seen: {
          with: count(having, name),
          without: count(without, name),
          repeats:
            failures.length >= 2 &&
            failures.some(({ members }) => members.length === 1) &&
            !without.filter(near).some(failedIn(name)),
          links: [...new Set(links)].filter((url) => url !== newest.url),
        },
      }
    })
    .sort(
      (a, b) =>
        Number(b.seen.repeats) - Number(a.seen.repeats) ||
        b.seen.with.failed - a.seen.with.failed,
    )
}
