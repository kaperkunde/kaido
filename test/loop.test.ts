import type { FakeLlm } from "@kaperkunde/ai/testing"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { tick as fixTick } from "@/lib/core/fix/tick"
import { tick as forgeTick } from "@/lib/core/forge/tick"
import { handleForgeWebhook } from "@/lib/core/forge/webhook"
import { handleReport } from "@/lib/core/intake/api"
import { sendDue, type SendDeps } from "@/lib/core/notify/send"
import { findApp } from "@/lib/core/portal/apps"
import { redeemLink } from "@/lib/core/portal/confirm"
import { publicIssue } from "@/lib/core/portal/status"
import { submitReport } from "@/lib/core/portal/submit"
import { approveReview } from "@/lib/core/review/execute"
import { startReviewRun } from "@/lib/core/review/run"
import { signBody } from "@/lib/core/security/hmac"
import { secretBox } from "@/lib/core/security/secrets"

import { createTestDb, type TestDb } from "./db"
import {
  makeApiKey,
  makeApp,
  makeConnection,
  makeGithubApp,
  makeOrg,
  makeRepo,
} from "./factories"
import { createFakeLlm, resetOverrides, useFakes, useLlmEnv } from "./fakes"

/**
 * The whole loop on fakes: reports on three channels, duplicates merged, the
 * reviewer asks a person, the approved fix is merged, and every watcher hears
 * about it once.
 */

const TEXT = "Sync stops with a 401 after renaming a folder"

describe("the loop", () => {
  let test: TestDb
  let llm: FakeLlm
  let restore: () => void
  let fakes: ReturnType<typeof useFakes>

  beforeAll(async () => {
    test = await createTestDb()
    llm = await createFakeLlm()
    restore = useLlmEnv(llm.baseURL)
    fakes = useFakes()
  })
  afterAll(async () => {
    resetOverrides()
    restore()
    await llm.close()
    await test.close()
  })

  it("goes from a report to a fixed issue", async () => {
    const { db } = test
    await makeGithubApp(db)
    const org = await makeOrg(db)
    const app = await makeApp(db, {
      orgId: org.id,
      portalEnabled: true,
      portalRequireConfirmation: true,
      acceptedTrust: ["unverified_email", "verified_email"],
    })
    await db.app.update({
      where: { id: app.id },
      data: {
        webhookUrl: "https://app.example/hooks/kaido",
        webhookSecretBox: secretBox(`app-webhook:${app.id}`).seal("hook"),
      },
    })
    const connection = await makeConnection(db, { orgId: org.id })
    const repo = await makeRepo(db, {
      appId: app.id,
      connectionId: connection.id,
    })
    const { key } = await makeApiKey(db, app.id)

    const report = async (reporter: string) => {
      const response = await handleReport(
        db,
        new Request("http://localhost:3000/api/v1/reports", {
          method: "POST",
          headers: { authorization: `Bearer ${key}` },
          body: JSON.stringify({
            text: TEXT,
            reporter,
            email: `${reporter}@example.org`,
          }),
        }),
      )
      expect(response.status).toBe(201)
      return (await response.json()) as { issue: number; outcome: string }
    }
    const first = await report("u1")
    expect(first.outcome).toBe("new")
    expect(await report("u2")).toMatchObject({
      issue: first.issue,
      outcome: "merged",
    })

    // A portal report is held until the address is confirmed.
    const publicApp = (await findApp(db, org.slug, app.slug))!
    const sent = await submitReport(db, {
      app: publicApp,
      text: TEXT,
      email: "sam@example.org",
      honeypot: "",
      ip: "203.0.113.7",
    })
    expect(sent).toMatchObject({ ok: true, kind: "check_email" })
    const link = new URL(fakes.mail.at(-1)!.cta!.url)
    const redeemed = await redeemLink(
      db,
      publicApp,
      link.searchParams.get("token")!,
    )
    expect(redeemed).toMatchObject({ ok: true })

    const webhook = async (event: string, payload: object, id: string) => {
      const rawBody = JSON.stringify({
        installation: { id: Number(connection.installationId) },
        repository: { full_name: repo.fullName },
        ...payload,
      })
      const answer = await handleForgeWebhook(db, {
        provider: "github",
        rawBody,
        headers: new Headers({
          "x-github-event": event,
          "x-github-delivery": id,
          "x-hub-signature-256": signBody("test-secret", rawBody),
        }),
      })
      expect(answer.status).toBe(202)
    }
    await webhook(
      "issues",
      {
        action: "opened",
        issue: {
          number: 12,
          title: TEXT,
          body: "",
          state: "open",
          html_url: "https://github.com/acme/web/issues/12",
          user: { login: "kim", type: "User" },
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:00:00Z",
        },
      },
      "opened",
    )

    const issue = await db.issue.findUniqueOrThrow({
      where: { orgId_number: { orgId: org.id, number: first.issue } },
    })
    expect(await db.issue.count({ where: { orgId: org.id } })).toBe(1)
    expect(await db.report.count({ where: { issueId: issue.id } })).toBe(4)

    llm.setScript(() => ({
      calls: [
        {
          name: "submit_verdict",
          args: {
            kind: "human_review",
            recommended: { kind: "fix", repoId: repo.id },
            reasoning: "Touches sign-in.",
            title: "Sync fails after a rename",
            publicSummary: "Sync fails after a folder is renamed.",
          },
        },
      ],
    }))
    const review = await startReviewRun(db, {
      orgId: org.id,
      trigger: "manual",
    })
    if (!review.ok) throw new Error(review.message)
    expect((await review.done).counts).toEqual({ human_review: 1 })
    const current = () =>
      db.issue.findUniqueOrThrow({ where: { id: issue.id } })
    expect((await current()).status).toBe("waiting_review")

    const approved = await approveReview(db, {
      issueId: issue.id,
      by: { userId: "admin", name: "Kim" },
    })
    expect(approved).toMatchObject({ ok: true })
    expect((await current()).status).toBe("fix_running")

    const run = () =>
      db.fixRun.findFirstOrThrow({ where: { issueId: issue.id } })
    let minutes = 0
    const later = () => new Date(Date.now() + ++minutes * 60_000)
    const tickUntil = async (state: string) => {
      for (let i = 0; i < 5 && (await run()).state !== state; i++) {
        await fixTick(db, later())
      }
      expect((await run()).state).toBe(state)
    }
    await tickUntil("session_running")
    const session = (await run()).sessionId!
    fakes.forge.branches.add(`${repo.fullName}:claude/fix-sync`)
    fakes.fixer.set(session, {
      state: "turn_ended",
      branch: "claude/fix-sync",
    })
    await tickUntil("pr_open")

    const merge = {
      action: "closed",
      pull_request: { number: (await run()).prNumber, merged: true },
    }
    await webhook("pull_request", merge, "merged")
    // Delivered twice by the forge, or again under a new id: still once.
    await webhook("pull_request", merge, "merged")
    await webhook("pull_request", merge, "merged-again")
    expect((await run()).state).toBe("merged")
    expect(await current()).toMatchObject({
      status: "closed",
      closeReason: "fixed",
    })

    // The forge copy is closed by Kaido, once.
    await forgeTick(db, new Date())
    await forgeTick(db, new Date())
    expect(
      fakes.forge.calls.filter((call) => call.method === "closeIssue"),
    ).toHaveLength(1)

    const posted: { url: string; event: string; reporter: string }[] = []
    const deps: SendDeps = {
      fetch: async (url, init) => {
        const body = JSON.parse(init.body) as {
          event: string
          reporter: { id: string }
        }
        posted.push({ url, event: body.event, reporter: body.reporter.id })
        return { status: 204 }
      },
    }
    await sendDue(db, new Date(Date.now() + 60_000), deps)
    await sendDue(db, new Date(Date.now() + 120_000), deps)

    const fixed = posted.filter((row) => row.event === "issue.fixed")
    expect(fixed.map((row) => row.reporter).sort()).toEqual(["u1", "u2"])
    const mails = fakes.mail.filter(
      (mail) => mail.to === "sam@example.org" && /fixed/i.test(mail.subject),
    )
    expect(mails).toHaveLength(1)
    expect(
      fakes.forge.comments.filter(
        (comment) => comment.number === 12 && /merged/i.test(comment.body),
      ),
    ).toHaveLength(1)
    expect(await db.notification.count({ where: { status: "failed" } })).toBe(0)

    expect(
      await publicIssue(db, publicApp, first.issue, { admin: true }),
    ).toMatchObject({
      status: "closed",
      closeReason: "fixed",
    })
  })
})
