import {
  fail,
  ok,
  slugify,
  uniqueSlug,
  type Result,
} from "@kaperkunde/next-kit"

/** Slugs of organizations and apps: they are parts of portal URLs. */

export const SLUG_MAX = 48
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** Top-level routes: an organization by one of these names would be unreachable. */
export const RESERVED_ORG_SLUGS: readonly string[] = [
  "about",
  "agents",
  "api",
  "apps",
  "branding",
  "fix-runs",
  "health",
  "invite",
  "issues",
  "kaido",
  "legal",
  "mcp",
  "my-issues",
  "oauth",
  "overview",
  "pull-requests",
  "reporters",
  "repositories",
  "rules",
  "settings",
  "setup",
  "sign-in",
  "welcome",
]

/** `/apps/new` is the form. */
export const RESERVED_APP_SLUGS: readonly string[] = ["new"]

/**
 * The slug to store. A given one is kept or refused; without one it is made
 * from the name and numbered until free.
 */
export function chooseSlug({
  given,
  name,
  taken,
  reserved,
  fallback,
}: {
  given?: string
  name: string
  taken: readonly string[]
  reserved: readonly string[]
  fallback: string
}): Result<{ slug: string }> {
  if (given) {
    if (given.length > SLUG_MAX || !SLUG_PATTERN.test(given)) {
      return fail(
        "INVALID",
        /[./:]/.test(given)
          ? "This is a short name, like my-team. A domain or web address does not go here."
          : `Use lower case letters, numbers and dashes, like my-team. At most ${SLUG_MAX} characters.`,
        { field: "slug" },
      )
    }
    if (reserved.includes(given)) {
      return fail("INVALID", "Kaido uses that name itself. Pick another.", {
        field: "slug",
      })
    }
    if (taken.includes(given)) {
      return fail("CONFLICT", "That name is already used.", { field: "slug" })
    }
    return ok({ slug: given })
  }
  const base = slugify(name, { maxLength: SLUG_MAX - 4 }) || fallback
  return ok({ slug: uniqueSlug(base, [...taken, ...reserved], "-") })
}
