"use client"

import { usePathname, useSearchParams } from "next/navigation"
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from "react"
import { createPortal } from "react-dom"

import type { CardView } from "@/lib/core/cards/types"

import { ChatPanel } from "./chat-panel"
import { openChats, type ChatStep, type OpenChat } from "./open-chats"

type Chats = {
  chats: OpenChat[]
  at: string
  step: (step: ChatStep) => void
  /** To where the chats stand that no card has beside it. */
  dock: (node: HTMLElement) => void
}

const Context = createContext<Chats>({
  chats: [],
  at: "",
  step: () => {},
  dock: () => {},
})

/** An element that moves loses its focus and how far it was scrolled. */
function move(node: HTMLElement, to: HTMLElement) {
  const { activeElement } = document
  const list = node.querySelector("ol")
  const top = list?.scrollTop ?? 0
  const focused =
    activeElement instanceof HTMLElement && node.contains(activeElement)
      ? activeElement
      : null
  to.append(node)
  if (list) list.scrollTop = top
  focused?.focus({ preventScroll: true })
}

/**
 * The open chats of a page. What a person writes can move the issue, and its
 * card then goes to another list or off the page. So the chats live here, above
 * the page: each is drawn once, into a node that stands beside its card while
 * there is one, and else in a corner of the screen. Going to another page
 * closes them.
 */
export function ChatsProvider({
  org,
  children,
}: {
  org: string | null
  children: React.ReactNode
}) {
  const at = `${org} ${usePathname()}?${useSearchParams()}`
  const [all, step] = useReducer(openChats, [])
  const corner = useRef<HTMLDivElement>(null)
  const dock = useCallback((node: HTMLElement) => {
    if (corner.current) move(node, corner.current)
  }, [])

  useEffect(() => {
    const nodes = corner.current
    return () => {
      nodes?.replaceChildren()
      step({ do: "leave", at })
    }
  }, [at])

  const chats = useMemo(() => all.filter((chat) => chat.at === at), [all, at])
  const value = useMemo(() => ({ chats, at, step, dock }), [chats, at, dock])
  return (
    <Context value={value}>
      {children}
      <div
        ref={corner}
        className="fixed right-6 bottom-0 z-40 flex items-end gap-3"
      />
      {/* After the cards: a node has its place before its chat takes focus. */}
      {chats.map(
        ({ card, holder, node }) =>
          card.talk &&
          createPortal(
            <ChatPanel
              card={card}
              talk={card.talk}
              alone={holder === null}
              onClose={() => {
                node.remove()
                step({ do: "close", key: card.key })
              }}
            />,
            node,
            card.key,
          ),
      )}
    </Context>
  )
}

/** The chat of a card, for that card. `slot` is the ref of its place. */
export function useChatOf(card: CardView) {
  const id = useId()
  const { chats, at, step, dock } = useContext(Context)
  const chat = chats.find((one) => one.card.key === card.key)
  const isFree = chat?.holder === null
  const isHere = chat?.holder === id
  const node = chat?.node

  useLayoutEffect(() => {
    if (isFree || isHere) step({ do: "hold", card, holder: id })
  }, [isFree, isHere, card, id, step])
  useLayoutEffect(() => () => step({ do: "release", holder: id }), [id, step])

  const slot = useCallback(
    (place: HTMLElement | null) => {
      if (!place || !node) return
      const isFromElsewhere = node.isConnected
      move(node, place)
      // Its card may now be far down the page.
      if (isFromElsewhere) {
        node.firstElementChild?.scrollIntoView({ block: "nearest" })
      }
      return () => {
        // Not where the chat was closed.
        if (place.contains(node)) dock(node)
      }
    },
    [node, dock],
  )

  return {
    isOpen: isHere,
    slot,
    open: () => {
      const node = document.createElement("div")
      node.className = "contents"
      step({ do: "open", card, at, holder: id, node })
    },
    close: () => {
      node?.remove()
      step({ do: "close", key: card.key })
    },
  }
}
