import { describe, expect, it } from "vitest"

import type { ForgeOpenPullRequest } from "@/lib/core/contracts/forge"

import { draftWhy, storedDescription, type KnownRepo } from "./draft"
import { toStored } from "./snapshot"

const pull = (number: number, extra: Partial<ForgeOpenPullRequest> = {}) =>
  toStored({
    number,
    title: `Change ${number}`,
    author: "sam",
    isBot: false,
    draft: false,
    base: "main",
    head: `topic-${number}`,
    ownBranch: true,
    headSha: `sha-${number}`,
    headByPerson: true,
    labels: [],
    checks: "passed",
    conflicts: false,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    ...extra,
  })

const repos: KnownRepo[] = [
  { id: "r1", fullName: "acme/web", open: [pull(4)], whole: true },
  {
    id: "r2",
    fullName: "acme/shared-lib",
    open: [pull(12, { checks: "running" })],
    whole: true,
  },
]

const why = (
  body: string | undefined,
  extra: Partial<ForgeOpenPullRequest> = {},
) =>
  draftWhy(pull(9, { draft: true, body, ...extra }), {
    repo: "acme/web",
    repos,
  })

describe("why a pull request is a draft", () => {
  it("names what comes first, in another repository and a package", () => {
    const found = why(
      `Adds the new projects page.

Deliberately a draft, pending [shared-lib #12](https://github.com/acme/shared-lib/pull/12)
and publishing of @acme/sessions@0.2.1. Then update the dependency and verify it.

No action is needed from the author.`,
    )
    expect(found).toMatchObject({
      by: "dependency",
      what: "shared-lib #12, @acme/sessions 0.2.1",
      needs: [
        {
          name: "shared-lib #12",
          open: true,
          pull: { repoId: "r2", number: 12, checks: "running" },
        },
        { name: "@acme/sessions 0.2.1", open: null, pull: null },
      ],
      next: "Update the dependency and verify it.",
    })
    expect(found.says).toBe(
      "It is a draft that waits for shared-lib #12, @acme/sessions 0.2.1. Its description says: Deliberately a draft, pending PR acme/shared-lib#12 and publishing of @acme/sessions 0.2.1. Next: Update the dependency and verify it.",
    )
  })

  it.each([
    ["Blocked by #4.", "#4"],
    ["Depends on shared-lib #12", "shared-lib #12"],
    ["Draft until acme/other#3 is merged.", "other #3"],
    ["## Depends on\n- #4\n- acme/shared-lib#12", "#4, shared-lib #12"],
    ["- [ ] Wait for #4\n- [x] Blocked by #5", "#4"],
    ["Do not merge until #4 is in. I will add tests after.", "#4"],
  ])("waits for something else: %s", (body, what) => {
    expect(why(body)).toMatchObject({ by: "dependency", what })
  })

  it.each([
    ["TODO: write the tests.", "TODO: write the tests."],
    ["Adds a page.\n\n- [x] Page\n- [ ] Empty state", "Empty state."],
    ["## To do\n- Translate the texts", "Translate the texts."],
    ["This is not ready yet: the form is missing.", "This is not ready yet"],
    ["The author needs to choose a name.", "The author needs to choose"],
  ])("waits for its author: %s", (body, said) => {
    const found = why(body)
    expect(found).toMatchObject({ by: "author", needs: [], what: null })
    expect(found.says).toContain(`its author still has work to do`)
    expect(found.says).toContain(said)
  })

  it("has its author's next move where a review asks for changes", () => {
    const found = why("Blocked by #4.", { review: "changes" })
    expect(found.by).toBe("author")
    expect(found.says).toContain("Blocked by #4.")
  })

  it.each([
    ["nothing", ""],
    ["what it changes", "Fixes #4. The page waits for the server."],
    ["what is over", "No longer blocked by #4."],
    ["what it uses", "Depends on @acme/sessions 0.2.1 as before."],
    ["what the code does", "We still call the old API. We need to keep it."],
    ["a template", "<!-- TODO: say what it changes -->\n- [ ] Approved"],
    ["code", "```\nTODO: blocked by #4\n```\n> Blocked by #4"],
    ["itself", "Part 2, builds on #9"],
  ])("does not guess from %s", (_, body) => {
    expect(why(body)).toMatchObject({
      by: "unknown",
      needs: [],
      says: "It is a draft, and its description does not say why.",
    })
  })

  it("says when the description was not read", () => {
    expect(why(undefined)).toMatchObject({
      by: "unknown",
      says: "It is a draft, and its description has not been read yet.",
    })
  })

  it("only quotes a reason that names nothing it knows", () => {
    expect(why("Waiting for the vendor's answer.")).toMatchObject({
      by: "unknown",
      says: "It is a draft. Its description says: Waiting for the vendor's answer.",
    })
  })

  it("knows when what it waited for is over, and when it cannot tell", () => {
    const over = why("Blocked by PR #3. Next: update the package.")
    expect(over).toMatchObject({ by: "unknown", what: null })
    expect(over.says).toContain("no longer open: #3.")
    expect(over.next).toBe("Update the package.")
    // It can be an issue.
    expect(why("Blocked by #3.")).toMatchObject({
      by: "dependency",
      needs: [{ name: "#3", open: null }],
    })
    const both = why("Blocked by PR #3 and PR #4.")
    expect(both).toMatchObject({ by: "dependency", what: "#4" })
  })

  it("knows the one that it builds on", () => {
    expect(why("Adds a page.", { base: "topic-4" })).toMatchObject({
      by: "dependency",
      what: "#4",
      says: "It is a draft that builds on #4, which is still open.",
    })
  })

  it("keeps a description without secrets, addresses and comments", () => {
    const kept = storedDescription(
      "Hi\u202E <!-- hidden -->\r\n\r\n\r\n\r\nsam@example.com token=abcdef123\n<details>\nlog\n</details>\n@acme/sessions@1.2.3",
    )
    expect(kept).toBe("Hi\n\n[email] token=[redacted]\n\n@acme/sessions 1.2.3")
    expect(storedDescription("a ".repeat(9000)).length).toBeLessThan(6001)
  })

  it("reads the start of a long description, up to the end of a word", () => {
    const start = performance.now()
    const kept = storedDescription(`Blocked by #12\n${"a".repeat(60_000)}`)
    expect(performance.now() - start).toBeLessThan(1000)
    expect(kept).toMatch(/^Blocked by #12\na+…$/)
    expect(kept).toHaveLength(6000)

    // What is taken out before it makes room for what is at the end.
    const key = `-----BEGIN PRIVATE KEY-----\n${"x".repeat(7900)}\n-----END PRIVATE KEY-----`
    expect(storedDescription(`${key}\n${"b".repeat(60)} sam@example.com`)).toBe(
      "[redacted]",
    )
    const token = `password=${"x".repeat(7900)}`
    expect(storedDescription(`${token} sam@${"b".repeat(200)}.com`)).toBe(
      "password=[redacted]",
    )
  })
})
