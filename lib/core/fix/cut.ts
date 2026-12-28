/**
 * The first `max` characters, not ending in half of one. An emoji is two, and
 * Postgres refuses JSON with half of it.
 */
export const upTo = (text: string, max: number) =>
  text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "")

/** At most `max` characters, as a schema counts them: an emoji is one. */
export function cutShort(text: string, max: number): string {
  if (text.length <= max) return text
  const characters = [...text]
  return characters.length > max
    ? `${characters
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`
    : text
}

/**
 * One line, cut short: for what a session or the server said. Never with half
 * of a character (`\p{Cs}`).
 */
export function oneLine(value: string, max = 300): string {
  const line = value
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
  return line.length > max ? `${upTo(line, max - 1)}…` : line
}
