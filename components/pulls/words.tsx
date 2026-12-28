"use client"

import { useEffect, useRef, useState } from "react"

import { PULLS } from "@/lib/strings/pulls"

const CLAMP = { 3: "line-clamp-3", 4: "line-clamp-4" }

/** The button is as tall as a line and a half: less than this saves nothing. */
const WORTH_HIDING = 3

/** About what a line holds on a phone, until the browser has measured it. */
const LINE_CHARS = 50

/** Whether a text of `whole` lines gets shorter by showing `shown` of them. */
export const worthCutting = (whole: number, shown: number) =>
  whole >= shown + WORTH_HIDING

/**
 * Somebody else's words: plain text. A long one opens in its place, so it is
 * there once, short or whole. What is long depends on the width it has.
 */
export function Words({
  text,
  lines = 4,
}: {
  text: string
  /** How much of a long one shows at first. */
  lines?: keyof typeof CLAMP
}) {
  const ref = useRef<HTMLParagraphElement>(null)
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(() =>
    worthCutting(Math.ceil(text.length / LINE_CHARS), lines),
  )

  useEffect(() => {
    const words = ref.current
    if (!words) return
    const observer = new ResizeObserver(() => {
      // All of the text's height, cut or not, so the answer stays the same.
      const whole = words.scrollHeight
      // None in what is folded away: it is measured once that opens.
      if (whole === 0) return
      const line = parseFloat(getComputedStyle(words).lineHeight)
      setLong(worthCutting(Math.round(whole / line), lines))
    })
    observer.observe(words)
    return () => observer.disconnect()
  }, [text, lines])

  return (
    <div className="min-w-0 text-sm">
      <p
        ref={ref}
        className={`wrap-anywhere whitespace-pre-wrap ${long && !open ? CLAMP[lines] : ""}`}
      >
        {text}
      </p>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          // As tall as a target, without the empty space of one.
          className="-my-2 flex min-h-11 min-w-11 cursor-pointer items-center underline md:-my-1 md:min-h-8"
        >
          {open ? PULLS.less : PULLS.more}
        </button>
      )}
    </div>
  )
}
