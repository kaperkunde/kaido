import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
import type { SeenInBatch } from "@/lib/core/fix/failures"
import type { Db } from "@/lib/db"
import type { MergeBatch } from "@/lib/generated/prisma/client"

import type { Member } from "./store"

/**
 * What every test said of a change, while its batch was split down to it and in
 * the batches before. The last test alone can fail, or pass, by chance.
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
  /** What passed on `base` itself. Only read where something failed. */
  basePassed?: string[]
}

export type SeenRun = ForgeCheckRun & {
  seen?: SeenInBatch
  /** It repeats, but a single pass without the change is all that says so. */
  onePass?: boolean
}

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

/** The batch that it and all the others were split from. */
async function firstOf(db: Db, batch: MergeBatch): Promise<MergeBatch> {
  let first = batch
  while (first.parentId) {
    const parent = await db.mergeBatch.findUnique({
      where: { id: first.parentId },
    })
    if (!parent) break
    first = parent
  }
  return first
}

/** The tests of a batch and of all its parts, oldest first. */
async function testsUnder(db: Db, first: MergeBatch): Promise<Tested[]> {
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
 * All tests of the batches that this commit was in, one list for each batch
 * with its parts. The last list is that of `batch`. Those before count for as
 * long as the commit is the same, whoever asked for another test.
 */
export async function testsWith(
  db: Db,
  batch: MergeBatch,
  { number, head }: Member,
): Promise<Tested[][]> {
  const { id } = await firstOf(db, batch)
  const firsts = new Map<string, MergeBatch>()
  const having = await db.mergeBatch.findMany({
    where: {
      repoId: batch.repoId,
      base: batch.base,
      members: { array_contains: [{ number, head }] },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  })
  for (const one of having) {
    const first = await firstOf(db, one)
    firsts.set(first.id, first)
  }
  const before = [...firsts.values()].filter((first) => first.id !== id)
  const now = await db.mergeBatch.findUniqueOrThrow({ where: { id } })
  return Promise.all([...before, now].map((first) => testsUnder(db, first)))
}

/** What the commits said by themselves that these were built on, each once. */
function basesOf(tests: Tested[]): Pick<Tested, "failed" | "passed">[] {
  const own = new Map(
    tests.flatMap(({ base, basePassed }) =>
      // One that landed from here is among the tests.
      basePassed && !tests.some(({ sha }) => sha === base)
        ? [[base, basePassed] as const]
        : [],
    ),
  )
  return [...own.values()].map((passed) => ({ failed: [], passed }))
}

const isWith =
  ({ number, head }: Member) =>
  ({ members }: Tested) =>
    members.some((one) => one.number === number && one.head === head)

const failedIn = (name: string) => (test: Pick<Tested, "failed">) =>
  test.failed.some((run) => run.name === name)

/**
 * The tests of one batch on the same code: the base that this change was last
 * tested on there, and what it was before parts of the batch landed.
 */
function nearIn(tests: Tested[], member: Member): Tested[] {
  const last = tests.findLast(isWith(member))
  const bases = new Set(last && [last.base])
  for (const test of tests.toReversed()) {
    if (test.failed.length === 0 && bases.has(test.sha)) bases.add(test.base)
  }
  return tests.filter(({ base }) => bases.has(base))
}

/**
 * Every check that failed with this change, the one that repeats first. It
 * repeats when it failed at least twice, once with the change alone, and
 * passed without it at least once and never failed. For that only tests on the
 * same code are compared (`nearIn`), and what the base's own commit said
 * counts as one. Without a run to compare with, chance explains it as well, and
 * a single one can have passed by chance (`onePass`).
 */
export function failedWith(batches: Tested[][], member: Member): SeenRun[] {
  const isIn = isWith(member)
  const tests = batches.flat()
  const near = batches.flatMap((list) => nearIn(list, member))
  const having = tests.filter(isIn)
  const without = [...tests.filter((test) => !isIn(test)), ...basesOf(tests)]
  const count = (list: Pick<Tested, "failed" | "passed">[], name: string) => {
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
      const failures = near.filter(isIn).filter(failedIn(name))
      const compared = count(
        [...near.filter((test) => !isIn(test)), ...basesOf(near)],
        name,
      )
      const repeats =
        failures.length >= 2 &&
        failures.some(({ members }) => members.length === 1) &&
        compared.failed === 0 &&
        compared.ran > 0
      const links = runs.flatMap(({ url }) => url ?? [])
      return {
        name,
        url: newest.url,
        suiteId: newest.suiteId ?? null,
        state: "failed" as const,
        seen: {
          with: count(having, name),
          without: count(without, name),
          repeats,
          links: [...new Set(links)].filter((url) => url !== newest.url),
        },
        onePass: repeats && compared.ran === 1,
      }
    })
    .sort(
      (a, b) =>
        Number(b.seen.repeats) - Number(a.seen.repeats) ||
        b.seen.with.failed - a.seen.with.failed,
    )
}
