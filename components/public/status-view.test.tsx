import { renderToStaticMarkup } from "react-dom/server"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { StatusView } from "@/components/public/status-view"
import { findApp } from "@/lib/core/portal/apps"
import { publicIssue } from "@/lib/core/portal/status"
import { statusKey } from "@/lib/core/portal/status-link"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeReport, makeReporter } from "@/test/factories"

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())

describe("the status page", () => {
  it("shows the summary and nothing a reporter wrote or is", async () => {
    const row = await makeApp(test.db, { portalEnabled: true })
    const org = await test.db.organization.findUniqueOrThrow({
      where: { id: row.orgId },
    })
    const app = (await findApp(test.db, org.slug, row.slug))!
    const issue = await makeIssue(test.db, {
      appId: app.id,
      title: "Sync fails",
      publicSummary: "Syncing stops after a rename.",
      status: "fix_running",
      reportCount: 6,
    })
    const reporter = await makeReporter(test.db, {
      appId: app.id,
      email: "private@example.org",
    })
    await makeReport(test.db, {
      issueId: issue.id,
      reporterId: reporter.id,
      text: "my password is hunter2",
    })
    const view = (await publicIssue(test.db, app, issue.number, {
      key: statusKey(issue.id),
    }))!
    const html = renderToStaticMarkup(<StatusView issue={view} />)
    expect(html).toContain("Sync fails")
    expect(html).toContain("We are fixing this")
    expect(html).toContain("6 people reported this")
    expect(html).not.toContain("hunter2")
    expect(html).not.toContain("private@example.org")
  })
})
