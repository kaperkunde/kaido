import type { CardView } from "@/lib/core/cards/types"

/** A chat somebody has open. It outlives the card that it was opened on. */
export type OpenChat = {
  /** As it was last shown. */
  card: CardView
  /** The page it was opened on, with its filters. */
  at: string
  /** Which card on the page has it beside it. Null: none, so it stands alone. */
  holder: string | null
  /** What it is drawn in, which moves with it. */
  node: HTMLElement
}

export type ChatStep =
  | ({ do: "open" } & OpenChat)
  | { do: "close"; key: string }
  /** A card that is on the page: it takes a chat that no other one has. */
  | { do: "hold"; card: CardView; holder: string }
  /** That card is gone. */
  | { do: "release"; holder: string }
  | { do: "leave"; at: string }

export function openChats(chats: OpenChat[], step: ChatStep): OpenChat[] {
  switch (step.do) {
    case "open": {
      const { do: _, ...chat } = step
      return [...chats.filter(({ card }) => card.key !== chat.card.key), chat]
    }
    case "close":
      return chats.filter(({ card }) => card.key !== step.key)
    case "hold":
      return chats.map((chat) =>
        chat.card.key === step.card.key &&
        (chat.holder === null || chat.holder === step.holder)
          ? { ...chat, card: step.card, holder: step.holder }
          : chat,
      )
    case "release":
      return chats.map((chat) =>
        chat.holder === step.holder ? { ...chat, holder: null } : chat,
      )
    case "leave":
      return chats.filter(({ at }) => at !== step.at)
  }
}
