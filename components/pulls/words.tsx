"use client"

import { useState } from "react"

import { upTo } from "@/lib/core/fix/cut"
import { PULLS } from "@/lib/strings/pulls"

const SHORT = 180

/**
 * Somebody else's words: plain text. A long one opens in its place, so it is
 * there once, short or whole.
 */
export function Words({
  text,
  short = SHORT,
}: {
  text: string
  /** How much of a long one shows at first. */
  short?: number
}) {
  const [open, setOpen] = useState(false)
  if (text.length <= short) {
    return <span className="min-w-0 text-sm wrap-anywhere">{text}</span>
  }
  return (
    <div className="min-w-0 text-sm">
      <p className={`wrap-anywhere ${open ? "whitespace-pre-wrap" : ""}`}>
        {open ? text : `${upTo(text, short).replace(/\s+\S*$/, "")}…`}
      </p>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        // As tall as a target, without the empty space of one.
        className="-my-2 flex min-h-11 min-w-11 cursor-pointer items-center underline md:-my-1 md:min-h-8"
      >
        {open ? PULLS.less : PULLS.more}
      </button>
    </div>
  )
}
