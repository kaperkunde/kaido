import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { DraftWhy } from "@/lib/core/pulls/draft"
import type { PullRow } from "@/lib/core/pulls/list"

import { PullDetails } from "./pull-details"

vi.mock("next/link", () => ({
  default: (props: React.ComponentProps<"a">) => <a {...props} />,
}))
vi.mock("./batch-actions", () => ({ BatchActions: () => null }))
vi.mock("./cancel-merge", () => ({ CancelMerge: () => null }))

const html = (draftWhy: Partial<DraftWhy> | null) =>
  renderToStaticMarkup(
    <PullDetails
      pull={
        {
          title: "Change",
          repo: "acme/web",
          number: 1,
          openedBy: "people",
          author: "sam",
          createdAt: "2026-12-01T00:00:00Z",
          base: "main",
          draft: draftWhy !== null,
          checks: "passed",
          url: null,
          issueNumber: null,
          draftWhy: draftWhy && {
            needs: [],
            next: null,
            description: null,
            ...draftWhy,
          },
        } as unknown as PullRow
      }
    />,
  )

describe("the details of a draft", () => {
  it("link what it waits for, and show its description as plain text", () => {
    const shown = html({
      needs: [
        {
          name: "lib #7",
          open: true,
          pull: { repoId: "r2", number: 7, checks: "failed", draft: false },
        },
        { name: "@acme/lib 1.2.0", open: null, pull: null },
      ],
      next: "Update it.",
      description: "Pending <b>it</b>.",
    })
    expect(shown).toMatch(/<a [^>]*href="[^"]*r2[^"]*7"[^>]*>lib #7</)
    expect(shown).toContain("Checks failed")
    expect(shown).toContain("Not tracked here")
    expect(shown).toContain("Update it.")
    expect(shown).toContain("Pending &lt;b&gt;it&lt;/b&gt;.")
  })

  it("say that there is no description, and are not there for others", () => {
    expect(html({ description: "" })).toContain("It has no description.")
    expect(html(null)).not.toContain("Why it is a draft")
  })
})
