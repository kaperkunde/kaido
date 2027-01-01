import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Author } from "@/lib/core/rules/history"
import type { Db } from "@/lib/db"

import { chooseSlug, RESERVED_ORG_SLUGS } from "./slug"

export type OrganizationView = { id: string; slug: string; name: string }

const view = ({ id, slug, name }: OrganizationView) => ({ id, slug, name })

/** Another request took the slug between the check and the write. */
export const isUniqueViolation = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === "P2002"

const slugTaken = () =>
  fail("CONFLICT", "That name is already used.", { field: "slug" })

async function takenSlugs(db: Db, except?: string): Promise<string[]> {
  const rows = await db.organization.findMany({
    where: except ? { id: { not: except } } : {},
    select: { slug: true },
  })
  return rows.map((row) => row.slug)
}

export async function createOrganization(
  db: Db,
  input: { name: string; slug?: string; rules?: string; by: Author },
): Promise<Result<{ organization: OrganizationView }>> {
  const chosen = chooseSlug({
    given: input.slug,
    name: input.name,
    taken: await takenSlugs(db),
    reserved: RESERVED_ORG_SLUGS,
    fallback: "org",
  })
  if (!chosen.ok) return chosen
  const rules = input.rules ?? ""
  try {
    const org = await db.organization.create({
      data: {
        name: input.name,
        slug: chosen.slug,
        rules,
        ruleChanges: rules
          ? {
              create: { kind: "triage", before: "", after: rules, ...input.by },
            }
          : undefined,
      },
    })
    return ok({ organization: view(org) })
  } catch (error) {
    if (isUniqueViolation(error)) return slugTaken()
    throw error
  }
}

export async function updateOrganization(
  db: Db,
  orgId: string,
  input: { name?: string; slug?: string },
): Promise<Result<{ organization: OrganizationView }>> {
  const current = await db.organization.findUnique({ where: { id: orgId } })
  if (!current) return fail("NOT_FOUND", "That organization does not exist.")
  const data: { name?: string; slug?: string } = {}
  if (input.name) data.name = input.name
  if (input.slug && input.slug !== current.slug) {
    const chosen = chooseSlug({
      given: input.slug,
      name: current.name,
      taken: await takenSlugs(db, orgId),
      reserved: RESERVED_ORG_SLUGS,
      fallback: "org",
    })
    if (!chosen.ok) return chosen
    data.slug = chosen.slug
  }
  try {
    const org = await db.organization.update({ where: { id: orgId }, data })
    return ok({ organization: view(org) })
  } catch (error) {
    if (isUniqueViolation(error)) return slugTaken()
    throw error
  }
}
