import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { CardView } from "@/lib/core/cards/types"

import { WorkCard } from "./work-card"

// The package imports "next/link" without its extension, which Node refuses.
vi.mock("@kaperkunde/ui/button", () => ({
  Button: (props: React.ComponentProps<"button"> & { variant?: string }) => (
    <button {...props} data-variant={props.variant} />
  ),
  buttonVariants: () => "",
}))
vi.mock("@kaperkunde/ui/dialog", () => ({
  Dialog: () => null,
  DialogContent: () => null,
  DialogDescription: () => null,
  DialogFooter: () => null,
  DialogTitle: () => null,
}))
vi.mock("next/link", () => ({
  default: (props: React.ComponentProps<"a">) => <a {...props} />,
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {} }),
  usePathname: () => "/issues",
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("./act", () => ({
  usePress: () => ({ pending: false, error: null, press() {} }),
}))
vi.mock("./chat-panel", () => ({ ChatPanel: () => null }))
vi.mock("./comment-box", () => ({ CommentBox: () => null }))

const CARD: CardView = {
  of: "issue",
  key: "issue-12",
  name: "Shop #12",
  href: "/issues/12",
  badge: { severity: "S2" },
  title: "Exports <b>are</b> empty",
  state: {
    state: "needs_you",
    reason: "question",
    owner: "fixer",
    next: "you",
    what: null,
    title: "Fixer needs you",
    says: null,
    since: null,
  },
  summary: "Files over 10 MB are left out.",
  question: "Raise the limit?",
  answers: [
    {
      kind: "answer",
      label: "Raise it",
      act: { do: "say", number: 12, text: "Raise it" },
    },
    { kind: "answer", label: "Keep it", act: { do: "hold", number: 12 } },
  ],
  actions: [
    { kind: "close", label: "Close", act: { do: "hold", number: 12 } },
    { kind: "hold", label: "Hold", act: { do: "hold", number: 12 } },
  ],
  talk: { owner: "fixer", about: { number: 12 }, copy: null, sends: true },
}

const html = (over: Partial<CardView> = {}, page = false) =>
  renderToStaticMarkup(<WorkCard card={{ ...CARD, ...over }} page={page} />)

describe("the card", () => {
  it("says beside the question why a person is asked, with the setting", () => {
    const whyYou = {
      text: "Every merge is left to you.",
      setting: { name: "What happens to fixes", href: "/fixes/setup" },
    }
    const shown = html({ whyYou })
    expect(shown.indexOf(whyYou.text)).toBeGreaterThan(
      shown.indexOf("Raise the limit?"),
    )
    expect(shown.indexOf(whyYou.text)).toBeLessThan(shown.indexOf(">Raise it<"))
    expect(shown).toMatch(/href="\/fixes\/setup"[^>]*>Setting: What happens/)
    expect(html({ whyYou, question: null })).not.toContain(whyYou.text)
  })

  it("goes from the heading to one row of buttons, with nothing below", () => {
    const shown = html()
    const order = [
      "Fixer needs you",
      "S2",
      ">Shop #12<",
      "Files over 10 MB",
      "Raise the limit?",
      ">Raise it<",
      ">Keep it<",
      ">Close<",
      ">Hold<",
      "Chat</button>",
      "Comment</button>",
    ].map((words) => shown.indexOf(words))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(shown.split("Comment</button>")[1]!.replace(/<[^>]*>/g, "")).toBe("")
  })

  it("shows what is sent after a yes, before the buttons and as text", () => {
    const sends = '{ "query": "<b>limit</b>" }'
    const shown = html({ sends })
    const at = shown.indexOf("&lt;b&gt;limit")
    expect(at).toBeGreaterThan(shown.indexOf("Raise the limit?"))
    expect(at).toBeLessThan(shown.indexOf(">Raise it<"))
    expect(html({ sends, question: null })).not.toContain("limit&lt;")
  })

  it("has one blue button, the recommended answer", () => {
    const blue = (shown: string) =>
      [...shown.matchAll(/data-variant="default"[^>]*>([^<]*)/g)].map(
        ([, label]) => label,
      )
    expect(blue(html())).toEqual(["Raise it"])
    expect(blue(html({ question: null, answers: [] }))).toEqual([])
  })

  it("links to its page, but not from it, and shows words as text", () => {
    expect(html()).toContain('href="/issues/12"')
    expect(html({}, true)).not.toContain("href=")
    expect(html()).not.toContain("<b>are</b>")
  })

  it("links to what it waits for, without a question of its own", () => {
    const shown = html({
      question: null,
      answers: [],
      link: { words: "It waits for", label: "kit PR 9", href: "/pulls/9" },
    })
    expect(shown).toMatch(/It waits for <a href="\/pulls\/9"[^>]*>kit PR 9</)
    expect(shown).not.toContain("Raise")
  })

  it("has no question or summary where there is none", () => {
    const shown = html({ question: null, answers: [], summary: "" })
    expect(shown).not.toContain("Raise")
    expect(shown).not.toContain("Files over")
  })
})
