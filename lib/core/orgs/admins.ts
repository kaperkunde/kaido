import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { createAdmin, type Auth } from "@/lib/core/auth"
import { sendMail } from "@/lib/core/mail"
import { hashToken, newToken } from "@/lib/core/security/tokens"
import { absolute, paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"

/**
 * Admins of the install and their invitations. Every admin sees every
 * organization; there are no roles.
 */

export const INVITE_DAYS = 7
const INVITE_PREFIX = "kd_invite_"

export async function listAdmins(db: Db, now = new Date()) {
  const [admins, invites] = await Promise.all([
    db.user.findMany({ orderBy: { createdAt: "asc" } }),
    db.adminInvite.findMany({
      where: { acceptedAt: null },
      orderBy: { createdAt: "asc" },
      include: { invitedBy: { select: { name: true } } },
    }),
  ])
  return {
    admins: admins.map((user) => ({
      id: user.id,
      name: user.name,
      email: user.email,
      createdAt: user.createdAt.toISOString(),
    })),
    invites: invites.map((invite) => ({
      id: invite.id,
      email: invite.email,
      invitedBy: invite.invitedBy?.name ?? null,
      expiresAt: invite.expiresAt.toISOString(),
      expired: invite.expiresAt <= now,
    })),
  }
}

/** Mails a link. Inviting the same address again replaces the older one. */
export async function inviteAdmin(
  db: Db,
  input: { email: string; by: { id: string; name: string }; now?: Date },
): Promise<Result<{ email: string; expiresAt: string }>> {
  const email = input.email.trim().toLowerCase()
  const now = input.now ?? new Date()
  const existing = await db.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
  })
  if (existing) {
    return fail("CONFLICT", "That address is already an admin.", {
      field: "email",
    })
  }
  const { token, hash } = newToken(INVITE_PREFIX)
  const expiresAt = new Date(now.getTime() + INVITE_DAYS * 24 * 60 * 60 * 1000)
  const data = {
    tokenHash: hash,
    expiresAt,
    invitedById: input.by.id,
    acceptedAt: null,
    createdAt: now,
  }
  const invite = await db.adminInvite.upsert({
    where: { email },
    create: { email, ...data },
    update: data,
  })
  const sent = await sendMail(db, {
    to: email,
    subject: "You are invited to Kaido",
    heading: "Become an admin",
    paragraphs: [
      `${input.by.name} invited you to help run support here.`,
      `The link works once, for ${INVITE_DAYS} days.`,
    ],
    cta: { text: "Accept invitation", url: absolute(paths.invite(token)) },
    reason: "An admin invited this address.",
  })
  if (!sent.ok) {
    await db.adminInvite.delete({ where: { id: invite.id } })
    return fail(
      "UNAVAILABLE",
      "The invitation could not be mailed. Check the mail settings.",
    )
  }
  return ok({ email, expiresAt: expiresAt.toISOString() })
}

export async function revokeAdminInvite(db: Db, id: string): Promise<Result> {
  const removed = await db.adminInvite.deleteMany({
    where: { id, acceptedAt: null },
  })
  return removed.count
    ? ok()
    : fail("NOT_FOUND", "That invitation does not exist.")
}

/** Ends their access at once. The last admin stays. */
export async function removeAdmin(db: Db, userId: string): Promise<Result> {
  return db.$transaction(async (tx) => {
    // Two removals at once must not leave nobody.
    await tx.$queryRaw`SELECT "id" FROM "User" FOR UPDATE`
    const user = await tx.user.findUnique({ where: { id: userId } })
    if (!user) return fail("NOT_FOUND", "That admin does not exist.")
    if ((await tx.user.count()) <= 1) {
      return fail("CONFLICT", "The last admin cannot be removed.")
    }
    // These relations do not cascade from the user.
    await tx.oauthAccessToken.deleteMany({
      where: { OR: [{ userId }, { refreshToken: { userId } }] },
    })
    await tx.oauthRefreshToken.deleteMany({ where: { userId } })
    await tx.oauthConsent.deleteMany({ where: { userId } })
    // Nor may an invitation they sent, or one to them, let them back in.
    await tx.adminInvite.deleteMany({
      where: {
        OR: [{ invitedById: userId }, { email: user.email.toLowerCase() }],
      },
    })
    await tx.user.delete({ where: { id: userId } })
    return ok()
  })
}

/** The invitation a link stands for, or null when it is used or old. */
export async function findInvite(db: Db, token: string, now = new Date()) {
  if (!token.startsWith(INVITE_PREFIX)) return null
  const invite = await db.adminInvite.findUnique({
    where: { tokenHash: hashToken(token) },
  })
  if (!invite || invite.acceptedAt || invite.expiresAt <= now) return null
  return { id: invite.id, email: invite.email }
}

const gone = () =>
  fail("NOT_FOUND", "This invitation is no longer valid. Ask for a new one.")

/** Creates the invited admin and, with `headers`, signs them in. */
export async function acceptInvite(
  db: Db,
  auth: Auth,
  input: {
    token: string
    name: string
    password: string
    verify: string
    headers?: Headers
    now?: Date
  },
): Promise<Result<{ email: string }>> {
  const now = input.now ?? new Date()
  const invite = await findInvite(db, input.token, now)
  if (!invite) return gone()
  if (!input.name.trim()) {
    return fail("INVALID", "Say your name.", { field: "name" })
  }
  // Claimed first, so the link cannot be used twice at once.
  const claimed = await db.adminInvite.updateMany({
    where: {
      id: invite.id,
      tokenHash: hashToken(input.token),
      acceptedAt: null,
    },
    data: { acceptedAt: now },
  })
  if (claimed.count === 0) return gone()
  const release = () =>
    db.adminInvite.updateMany({
      where: { id: invite.id },
      data: { acceptedAt: null },
    })
  try {
    const created = await createAdmin(
      auth,
      {
        name: input.name.trim(),
        email: invite.email,
        password: input.password,
        verify: input.verify,
      },
      input.headers,
    )
    if (!created.ok) {
      await release()
      return fail("INVALID", created.message, { field: created.field })
    }
  } catch (error) {
    await release()
    throw error
  }
  await db.user.update({
    where: { email: invite.email },
    data: { emailVerified: true },
  })
  return ok({ email: invite.email })
}
