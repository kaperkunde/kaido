/** Accounts that update dependencies under an ordinary user's name. */
const BOT_NAMES =
  /^(dependabot|renovate|renovate-bot|forgejo-actions|gitea-actions)$|\[bot\]$/i

export const looksLikeBot = (login: string) => BOT_NAMES.test(login)

/**
 * Renovate keeps a status of its own pending until an update is old enough,
 * for days. Nothing runs then.
 */
export const onlyHeld = (pending: string[]): boolean =>
  pending.length > 0 && pending.every((name) => name.startsWith("renovate/"))
