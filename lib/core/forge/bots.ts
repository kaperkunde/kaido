/** Accounts that update dependencies under an ordinary user's name. */
const BOT_NAMES =
  /^(dependabot|renovate|renovate-bot|forgejo-actions|gitea-actions)$|\[bot\]$/i

export const looksLikeBot = (login: string) => BOT_NAMES.test(login)

/**
 * The apps that keep dependencies up to date. Only by the name an app has:
 * nobody can sign up with one.
 */
export const isUpdateBot = (login: string) =>
  login === "renovate[bot]" || login === "dependabot[bot]"

/**
 * What Renovate says about its own commits, as a status on them. It says
 * nothing about a commit somebody else adds, so none is to come there.
 */
export const saidByBot = (check: string) => check.startsWith("renovate/")

/** Pending until every release in an update is old enough. */
export const AGE_CHECK = "renovate/stability-days"

/**
 * Renovate keeps a status of its own pending until an update is old enough,
 * for days. Nothing runs then.
 */
export const onlyHeld = (pending: string[]): boolean =>
  pending.length > 0 && pending.every(saidByBot)
