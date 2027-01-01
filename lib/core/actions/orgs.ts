import { ok, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import {
  defineAction,
  requireOrg,
  type AnyAction,
} from "@/lib/core/contracts/action"
import * as tokens from "@/lib/core/orgs/admin-tokens"
import * as admins from "@/lib/core/orgs/admins"
import * as organizations from "@/lib/core/orgs/organizations"
import { SETUP_STEPS, setupProgress } from "@/lib/core/orgs/setup-progress"
import { SLUG_MAX } from "@/lib/core/orgs/slug"
import { authorOf } from "@/lib/core/rules/history"

const name = z.string().trim().min(1, "Give it a name.").max(80)
const slug = z.string().trim().toLowerCase().max(SLUG_MAX)
const organizationView = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
})
const done = z.object({ done: z.boolean() })
const asDone = (result: Result) => (result.ok ? ok({ done: true }) : result)
const id = z.string().min(1)

export const listOrganizations = defineAction({
  name: "list_organizations",
  title: "List organizations",
  description:
    "Use this when you need an organization's slug to pass to another tool.",
  kind: "read",
  input: z.object({}),
  output: z.object({
    organizations: z.array(organizationView.extend({ apps: z.number().int() })),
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

export const createOrganization = defineAction({
  name: "create_organization",
  title: "Create organization",
  description:
    "Use this when a new organization is needed to hold apps and their rules.",
  kind: "write",
  input: z.object({
    name: name.describe("The organization's name."),
    slug: slug
      .optional()
      .describe("Used in portal links. Made from the name when left out."),
    rules: z
      .string()
      .max(20_000)
      .optional()
      .describe("In plain words, how triage should decide."),
  }),
  output: z.object({ organization: organizationView }),
  async run(ctx, input) {
    return organizations.createOrganization(ctx.db, {
      ...input,
      by: await authorOf(ctx),
    })
  },
})

export const updateOrganization = defineAction({
  name: "update_organization",
  title: "Update organization",
  description:
    "Use this when the current organization's name or slug should change. A new slug changes its portal links.",
  kind: "write",
  idempotent: true,
  input: z.object({
    name: name.optional().describe("The new name."),
    slug: slug.optional().describe("The new slug. Old portal links stop."),
  }),
  output: z.object({ organization: organizationView }),
  async run(ctx, input) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    return organizations.updateOrganization(ctx.db, org.orgId, input)
  },
})

export const getSetupProgress = defineAction({
  name: "get_setup_progress",
  title: "Get setup progress",
  description:
    "Use this when you want to know which first-run setup steps are still open.",
  kind: "read",
  input: z.object({
    app: z
      .string()
      .optional()
      .describe("App slug. The first app when left out."),
  }),
  output: z.object({
    app: z.object({ slug: z.string(), name: z.string() }).nullable(),
    done: z.object(
      Object.fromEntries(SETUP_STEPS.map((step) => [step, z.boolean()])),
    ),
    nextStep: z.number().int().nullable(),
    fixerSignedIn: z.boolean().nullable(),
  }),
  async run({ db, orgId }, input) {
    return ok(await setupProgress(db, orgId, input.app))
  },
})

export const listAdmins = defineAction({
  name: "list_admins",
  title: "List admins",
  description:
    "Use this when you need the install's admins and open invitations.",
  kind: "read",
  input: z.object({}),
  output: z.object({
    admins: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        email: z.string(),
        createdAt: z.string(),
      }),
    ),
    invites: z.array(
      z.object({
        id: z.string(),
        email: z.string(),
        invitedBy: z.string().nullable(),
        expiresAt: z.string(),
        expired: z.boolean(),
      }),
    ),
  }),
  async run({ db, now }) {
    return ok(await admins.listAdmins(db, now))
  },
})

export const inviteAdmin = defineAction({
  name: "invite_admin",
  title: "Invite admin",
  description:
    "Use this when someone should become an admin of this install, with access to every organization. Mails them a link.",
  kind: "write",
  openWorld: true,
  input: z.object({
    email: z
      .string()
      .trim()
      .pipe(z.email("Give an email address."))
      .describe("Their email address."),
  }),
  output: z.object({ email: z.string(), expiresAt: z.string() }),
  async run({ db, admin, now }, { email }) {
    return admins.inviteAdmin(db, { email, by: admin, now })
  },
})

export const revokeAdminInvite = defineAction({
  name: "revoke_admin_invite",
  title: "Revoke admin invitation",
  description: "Use this when an open admin invitation should stop working.",
  kind: "write",
  destructive: true,
  input: z.object({ id: id.describe("The invitation's id.") }),
  output: done,
  async run({ db }, input) {
    return asDone(await admins.revokeAdminInvite(db, input.id))
  },
})

export const removeAdmin = defineAction({
  name: "remove_admin",
  title: "Remove admin",
  description:
    "Use this when an admin should lose all access. The last admin cannot be removed.",
  kind: "write",
  destructive: true,
  input: z.object({ id: id.describe("The admin's id, from list_admins.") }),
  output: done,
  async run({ db }, input) {
    return asDone(await admins.removeAdmin(db, input.id))
  },
})

export const listAdminTokens = defineAction({
  name: "list_admin_tokens",
  title: "List access tokens",
  description:
    "Use this when you need the access tokens for this admin endpoint.",
  kind: "read",
  input: z.object({}),
  output: z.object({
    tokens: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        prefix: z.string(),
        admin: z.string(),
        createdAt: z.string(),
        lastUsedAt: z.string().nullable(),
        expiresAt: z.string().nullable(),
        revokedAt: z.string().nullable(),
      }),
    ),
  }),
  async run({ db }) {
    return ok({ tokens: await tokens.listAdminTokens(db) })
  },
})

export const createAdminToken = defineAction({
  name: "create_admin_token",
  title: "Create access token",
  description:
    "Use this when an agent that cannot sign in with OAuth needs a token for this admin endpoint. The token is shown once and acts as you.",
  kind: "write",
  input: z.object({
    name: name.describe("What will use it."),
    expiresInDays: z.coerce
      .number()
      .int()
      .min(0)
      .max(3650)
      .default(90)
      .describe("Days until it stops working. 0 never expires."),
  }),
  output: z.object({
    id: z.string(),
    token: z.string(),
    prefix: z.string(),
    expiresAt: z.string().nullable(),
  }),
  async run({ db, admin, now }, input) {
    return tokens.createAdminToken(db, { userId: admin.id, ...input, now })
  },
})

export const revokeAdminToken = defineAction({
  name: "revoke_admin_token",
  title: "Revoke access token",
  description: "Use this when an access token should stop working.",
  kind: "write",
  destructive: true,
  input: z.object({ id: id.describe("The token's id.") }),
  output: done,
  async run({ db, now }, input) {
    return asDone(await tokens.revokeAdminToken(db, input.id, now))
  },
})

export const actions: AnyAction[] = [
  listOrganizations,
  createOrganization,
  updateOrganization,
  getSetupProgress,
  listAdmins,
  inviteAdmin,
  revokeAdminInvite,
  removeAdmin,
  listAdminTokens,
  createAdminToken,
  revokeAdminToken,
]
