/**
 * The first `max` characters, not ending in half of one. An emoji is two, and
 * Postgres refuses JSON with half of it.
 */
export const upTo = (text: string, max: number) =>
  text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "")
