/** Accounts that update dependencies under an ordinary user's name. */
const BOT_NAMES =
  /^(dependabot|renovate|renovate-bot|forgejo-actions|gitea-actions)$|\[bot\]$/i

export const looksLikeBot = (login: string) => BOT_NAMES.test(login)

/**
 * What Renovate says about its own commits, as a status on them. It says
 * nothing about a commit somebody else adds, so none is to come there.
 */
export const saidByBot = (check: string) => check.startsWith("renovate/")

/**
 * Renovate keeps a status of its own pending until an update is old enough,
 * for days. Nothing runs then.
 */
export const onlyHeld = (pending: string[]): boolean =>
  pending.length > 0 && pending.every(saidByBot)
