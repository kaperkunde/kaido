import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
import { tick } from "@/lib/core/fix/tick"
import type { Prisma } from "@/lib/generated/prisma/client"

import type { TestDb } from "./db"
import { makeApp, makeRepo } from "./factories"
import type { useFakes } from "./fakes"
import type { FakeForge } from "./fake-forge"

/** A repository with somebody's pull requests on it, moved along by hand. */

export const MINUTE = 60_000

export const ciCheck = (
  state: ForgeCheckRun["state"],
  name = "test",
): ForgeCheckRun => ({ name, state, url: `https://ci.example/${name}` })

/** Checks on one machine, which does them one after another from `from`. */
export const oneMachine = (
  names: string[],
  { from, now, minutes }: { from: Date; now: Date; minutes: number },
): ForgeCheckRun[] =>
  names.map((name, i) => {
    const startedAt = new Date(+from + i * minutes * MINUTE)
    const finishedAt = new Date(+startedAt + minutes * MINUTE)
    if (now < startedAt) return { ...ciCheck("pending", name), queued: true }
    return now < finishedAt
      ? { ...ciCheck("pending", name), startedAt }
      : { ...ciCheck("passed", name), startedAt, finishedAt }
  })

export function pullBench(
  test: () => TestDb,
  fakes: () => ReturnType<typeof useFakes>,
) {
  let now = new Date()

  const bench = {
    now: () => now,
    reset() {
      now = new Date()
    },
    /** A minute or more later, the scheduler comes round again. */
    async pass(minutes = 1) {
      now = new Date(now.getTime() + minutes * MINUTE)
      await tick(test().db, now)
    },
    async repo(data: Partial<Prisma.RepoUncheckedCreateInput> = {}) {
      const app = await makeApp(test().db)
      return makeRepo(test().db, { appId: app.id, ...data })
    },
    /** An open pull request, red unless said otherwise. */
    open(
      repo: string,
      number: number,
      extra: Partial<
        FakeForge["openPulls"] extends Map<string, infer P> ? P : never
      > & {
        checks?: ForgeCheckRun[]
      } = {},
    ) {
      const { checks = [ciCheck("failed")], ...rest } = extra
      const pull = {
        state: "open" as const,
        merged: false,
        draft: false,
        title: `Change ${number}`,
        author: "sam",
        head: `topic-${number}`,
        base: "main",
        ownBranch: true,
        mergeable: true,
        blocked: false,
        headByPerson: true,
        ...rest,
      }
      const forge = fakes().forge
      forge.openPulls.set(`${repo}#${number}`, pull)
      forge.branches.add(`${repo}:${pull.head}`)
      forge.checks.set(`sha:${pull.head}`, checks)
      return pull
    },
    run(repoId: string, prNumber = 1) {
      return test().db.pullRun.findFirstOrThrow({
        where: { repoId, prNumber },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      })
    },
    /**
     * The session ends its turn, having pushed commits to its own branch.
     * The commit they end at has the given checks.
     */
    async push(
      repoId: string,
      {
        prNumber = 1,
        files = ["src/sync.ts"],
        said,
        checks = [ciCheck("passed")],
      }: {
        prNumber?: number
        files?: string[]
        said?: string
        checks?: ForgeCheckRun[]
      } = {},
    ) {
      const run = await bench.run(repoId, prNumber)
      const repo = await test().db.repo.findUniqueOrThrow({
        where: { id: repoId },
      })
      const forge = fakes().forge
      // Every session has a branch of its own.
      const branch = `claude/task-${run.sessionId}`
      const sha = `sha:${branch}`
      forge.branches.add(`${repo.fullName}:${branch}`)
      forge.diffs.set(
        `${repo.fullName}:${run.headSha.replace(/^sha:/, "")}...${branch}`,
        { files, additions: 2, deletions: 1 },
      )
      forge.diffs.set(`${repo.fullName}:${run.baseRef}...${branch}`, {
        files,
        additions: 2,
        deletions: 1,
      })
      forge.checks.set(sha, checks)
      fakes().fixer.set(run.sessionId!, {
        state: "turn_ended",
        branch,
        ...(said ? { lastMessage: { text: said } } : {}),
      })
      return { branch, sha }
    },
    sessions: () => [...fakes().fixer.sessions.values()],
    calls: (method: string) =>
      fakes().forge.calls.filter((call) => call.method === method),
  }
  return bench
}
