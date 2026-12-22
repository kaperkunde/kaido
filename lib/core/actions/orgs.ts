import { ok } from "@kaperkunde/next-kit"
import { z } from "zod"

import { defineAction, type AnyAction } from "@/lib/core/contracts/action"

export const listOrganizations = defineAction({
  name: "list_organizations",
  title: "List organizations",
  description:
    "Use this when you need an organization's slug to pass to another tool.",
  kind: "read",
  input: z.object({}),
  output: z.object({
    organizations: z.array(
      z.object({
        id: z.string(),
        slug: z.string(),
        name: z.string(),
        apps: z.number().int(),
      }),
    ),
  }),
  async run({ db }) {
    const rows = await db.organization.findMany({
      orderBy: { createdAt: "asc" },
      include: { _count: { select: { apps: true } } },
    })
    return ok({
      organizations: rows.map((org) => ({
        id: org.id,
        slug: org.slug,
        name: org.name,
        apps: org._count.apps,
      })),
    })
  },
})

// TODO(seam:admin): the organization actions.
export const actions: AnyAction[] = [listOrganizations]
