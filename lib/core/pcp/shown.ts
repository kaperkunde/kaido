import { QUESTION } from "@/lib/strings/cards"

/**
 * Text as a person reads it before saying yes: what would not show, or would
 * turn the direction of what follows, is written out (`\u202e`). In a file of
 * its own, as the browser needs it too.
 */
export const shown = (text: string) =>
  text.replace(
    /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
    (hidden) =>
      [...Array(hidden.length).keys()]
        .map((i) => `\\u${hidden.charCodeAt(i).toString(16).padStart(4, "0")}`)
        .join(""),
  )

/**
 * What a person is asked about a call, the same in every place. The tool is the
 * call's own; what it does is what the session says.
 */
export const callQuestion = (call: { tool: string; does: string | null }) =>
  QUESTION.tool(shown(call.tool), call.does)
