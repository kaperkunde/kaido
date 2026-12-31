import { describe, expect, it } from "vitest"

import type { CardView } from "@/lib/core/cards/types"

import { openChats, type ChatStep, type OpenChat } from "./open-chats"

const card = (key: string, question: string | null = null) =>
  ({ key, question }) as CardView
const node = {} as HTMLElement
const open = (key: string, holder: string, at = "/issues"): ChatStep => ({
  do: "open",
  card: card(key),
  at,
  holder,
  node,
})
const after = (...steps: ChatStep[]) =>
  steps.reduce<OpenChat[]>(openChats, []).map((chat) => ({
    key: chat.card.key,
    question: chat.card.question,
    holder: chat.holder,
  }))

describe("the open chats of a page", () => {
  it("keep one whose card left the page, as it was last shown", () => {
    expect(
      after(
        open("issue-1", "a"),
        { do: "hold", card: card("issue-1", "Merge it?"), holder: "a" },
        { do: "release", holder: "a" },
      ),
    ).toEqual([{ key: "issue-1", question: "Merge it?", holder: null }])
  })

  it("go with a card to another list", () => {
    expect(
      after(
        open("issue-1", "a"),
        { do: "release", holder: "a" },
        { do: "hold", card: card("issue-2"), holder: "b" },
        { do: "hold", card: card("issue-1"), holder: "c" },
      ),
    ).toEqual([{ key: "issue-1", question: null, holder: "c" }])
  })

  it("stay with one card where two are of the same issue", () => {
    expect(
      after(open("issue-1", "a"), {
        do: "hold",
        card: card("issue-1", "Merge it?"),
        holder: "b",
      }),
    ).toEqual([{ key: "issue-1", question: null, holder: "a" }])
  })

  it("close alone, or with their page", () => {
    const two = [open("issue-1", "a"), open("issue-2", "b", "/overview")]
    expect(after(...two, { do: "close", key: "issue-1" })).toHaveLength(1)
    expect(after(...two, { do: "leave", at: "/issues" })).toMatchObject([
      { key: "issue-2" },
    ])
  })
})
