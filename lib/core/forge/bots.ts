/** Accounts that update dependencies under an ordinary user's name. */
const BOT_NAMES =
  /^(dependabot|renovate|renovate-bot|forgejo-actions|gitea-actions)$|\[bot\]$/i

export const looksLikeBot = (login: string) => BOT_NAMES.test(login)
