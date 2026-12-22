import { nextFixRunNumber, nextIssueNumber } from "@/lib/core/counters"
import { newToken, API_KEY_PREFIX } from "@/lib/core/security/tokens"
import { secretBox } from "@/lib/core/security/secrets"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"

/** Rows for tests. Pass only what the test cares about. */

let sequence = 0
const next = () => ++sequence

export async function makeAdmin(
  db: Db,
  data: Partial<Prisma.UserUncheckedCreateInput> = {},
) {
  const n = next()
  return db.user.create({
    data: {
      id: `user_${n}`,
      name: `Admin ${n}`,
      email: `admin${n}@example.org`,
      ...data,
    },
  })
}

export async function makeOrg(
  db: Db,
  data: Partial<Prisma.OrganizationUncheckedCreateInput> = {},
) {
  const n = next()
  return db.organization.create({
    data: { slug: `org-${n}`, name: `Org ${n}`, ...data },
  })
}

export async function makeApp(
  db: Db,
  data: Partial<Prisma.AppUncheckedCreateInput> = {},
) {
  const n = next()
  return db.app.create({
    data: {
      orgId: data.orgId ?? (await makeOrg(db)).id,
      slug: `app-${n}`,
      name: `App ${n}`,
      ...data,
    },
  })
}

/** Returns the key itself beside the row. */
export async function makeApiKey(db: Db, appId: string) {
  const { token, hash, prefix } = newToken(API_KEY_PREFIX)
  const row = await db.apiKey.create({
    data: { appId, label: "Test", keyHash: hash, prefix },
  })
  return { ...row, key: token }
}

/** GitHub connections are App installations; Forgejo ones hold a token. */
export async function makeConnection(
  db: Db,
  data: Partial<Prisma.ForgeConnectionUncheckedCreateInput> = {},
) {
  const n = next()
  const id = data.id ?? `conn_${n}`
  const provider = data.provider ?? "github"
  return db.forgeConnection.create({
    data: {
      id,
      orgId: data.orgId ?? (await makeOrg(db)).id,
      provider,
      ...(provider === "github"
        ? { installationId: String(1000 + n), accountLogin: "acme" }
        : {
            baseUrl: "https://forge.example",
            tokenBox: secretBox(`forge-token:${id}`).seal("test-token"),
            webhookSecretBox: secretBox(`forge-webhook:${id}`).seal(
              "test-secret",
            ),
          }),
      ...data,
    },
  })
}

/** The install's GitHub App. Its webhook secret is "test-secret". */
export async function makeGithubApp(
  db: Db,
  data: Partial<Prisma.GithubAppUncheckedCreateInput> = {},
) {
  return db.githubApp.create({
    data: {
      appId: "1",
      slug: "kaido-test",
      name: "Kaido test",
      htmlUrl: "https://github.com/apps/kaido-test",
      ownerLogin: "acme",
      clientId: "client-id",
      clientSecretBox: secretBox("github-app:client-secret").seal("secret"),
      privateKeyBox: secretBox("github-app:private-key").seal("test-key"),
      webhookSecretBox: secretBox("github-app:webhook-secret").seal(
        "test-secret",
      ),
      ...data,
    },
  })
}

/** A repository; `appId` names an app that uses it (a new one if left out). */
export async function makeRepo(
  db: Db,
  {
    appId: given,
    ...data
  }: Partial<Prisma.RepoUncheckedCreateInput> & { appId?: string } = {},
) {
  const appId = given ?? (await makeApp(db)).id
  const app = await db.app.findUniqueOrThrow({ where: { id: appId } })
  return db.repo.create({
    data: {
      orgId: app.orgId,
      connectionId:
        data.connectionId ??
        (await makeConnection(db, { orgId: app.orgId })).id,
      fullName: `acme/repo-${next()}`,
      fixingEnabled: true,
      apps: { create: { appId } },
      ...data,
    },
  })
}

export async function makeReporter(
  db: Db,
  data: Partial<Prisma.ReporterUncheckedCreateInput> = {},
) {
  return db.reporter.create({
    data: {
      appId: data.appId ?? (await makeApp(db)).id,
      externalId: `reporter-${next()}`,
      trust: "unverified_email",
      ...data,
    },
  })
}

export async function makeIssue(
  db: Db,
  data: Partial<Prisma.IssueUncheckedCreateInput> = {},
) {
  const appId = data.appId ?? (await makeApp(db)).id
  const app = await db.app.findUniqueOrThrow({ where: { id: appId } })
  return db.$transaction(async (tx) =>
    tx.issue.create({
      data: {
        appId,
        orgId: app.orgId,
        number: await nextIssueNumber(tx, app.orgId),
        ...data,
      },
    }),
  )
}

export async function makeReport(
  db: Db,
  data: Partial<Prisma.ReportUncheckedCreateInput> & { issueId: string },
) {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: data.issueId },
  })
  return db.report.create({
    data: {
      appId: issue.appId,
      reporterId:
        data.reporterId ?? (await makeReporter(db, { appId: issue.appId })).id,
      channel: "api",
      trust: "unverified_email",
      text: `Something is broken (${next()})`,
      ...data,
    },
  })
}

export async function makeFixRun(
  db: Db,
  data: Partial<Prisma.FixRunUncheckedCreateInput> & {
    issueId: string
    repoId: string
  },
) {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: data.issueId },
  })
  return db.$transaction(async (tx) =>
    tx.fixRun.create({
      data: {
        orgId: issue.orgId,
        number: await nextFixRunNumber(tx, issue.orgId),
        strategy: "pr",
        baseBranch: "main",
        ...data,
      },
    }),
  )
}
