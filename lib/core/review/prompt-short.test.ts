import { describe, expect, it } from "vitest"

import { issueMessage } from "./prompt"

describe("a short task", () => {
  const move = {
    id: "other-repo",
    fullName: "acme/other",
    app: "Other",
    holds: "Another app",
  }
  const limits = {
    reports: 3,
    reportChars: 500,
    otherChars: 60,
    noteChars: 500,
    said: false,
  }
  const about = (reads: boolean) =>
    issueMessage({
      limits: { ...limits, reads },
      repos: [{ id: "own-repo", fullName: "acme/app" }],
      moves: [move],
      reads: [],
      candidates: [],
      issue: {
        number: 1,
        status: "new",
        appName: "App",
        createdAt: new Date(),
        reportCount: 1,
        watchers: 0,
        reporters: 1,
        title: null,
        reports: [],
        notes: [],
        earlier: [],
      },
    })

  it("leaves out the repositories an issue may move to", () => {
    expect(about(true)).toContain("other-repo")
    expect(about(false)).not.toContain("other-repo")
    expect(about(false)).toContain("own-repo")
  })
})
