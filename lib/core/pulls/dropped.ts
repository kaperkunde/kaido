import type { StoredPull } from "./snapshot"

const RENOVATE = /^renovate(-bot|\[bot\])?$/i
const DROPPED = / - (abandoned|autoclosed)$/

/**
 * Renovate gave up on the update, but left it open because somebody else had
 * pushed to it. A title alone proves nothing: anybody can write one.
 */
export const droppedByRenovate = (
  pull: Pick<StoredPull, "title" | "author" | "isBot">,
) => pull.isBot && RENOVATE.test(pull.author) && DROPPED.test(pull.title)
