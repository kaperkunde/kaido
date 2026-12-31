import { createVerify, generateKeyPairSync } from "node:crypto"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { actions } from "@/lib/core/actions/forge"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { secretBox } from "@/lib/core/security/secrets"
import { resetEnv } from "@/lib/env"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeApp, makeFixRun, makeIssue } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { forgetInstallationTokens } from "./github/app"
import { setForgeFetch } from "./http"
import { finishManifest, safeReturnTo, takeState } from "./setup"

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
})

const calls: { url: string; authorization?: string }[] = []

/** GitHub and a Forgejo server, as much as linking needs. */
const answers: [RegExp, unknown][] = [
  [
    /api\.github\.com\/app-manifests\/good\/conversions$/,
    {
      id: 42,
      slug: "kaido-acme",
      name: "Kaido acme",
      html_url: "https://github.com/apps/kaido-acme",
      owner: { login: "acme" },
      client_id: "cid",
      client_secret: "csecret",
      webhook_secret: "whsecret",
      pem: privateKey,
    },
  ],
  [
    /\/app\/installations\/99$/,
    {
      id: 99,
      account: { login: "acme" },
      permissions: { issues: "write", contents: "read", metadata: "read" },
    },
  ],
  [/\/app\/installations\?/, [{ id: 99, account: { login: "acme" } }]],
  [
    /\/app\/installations\/99\/access_tokens$/,
    {
      token: "ghs_x",
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    },
  ],
  [/api\.github\.com\/repos\/acme\/web$/, { default_branch: "trunk" }],
  [
    /\/installation\/repositories\?per_page=100$/,
    {
      repositories: [
        { full_name: "acme/Web", private: true },
        { full_name: "acme/old", private: false, archived: true },
        { full_name: "acme/api", private: false },
      ],
    },
  ],
  [/forge\.example\/api\/v1\/user$/, { login: "kai" }],
  [
    /forge\.example\/api\/v1\/repos\/acme\/lib$/,
    { default_branch: "main", permissions: { push: true, admin: true } },
  ],
  [/forge\.example\/api\/v1\/repos\/acme\/lib\/hooks\?/, []],
  [/forge\.example\/api\/v1\/repos\/acme\/lib\/hooks$/, { id: 5 }],
]

describe("connecting a forge", () => {
  let test: TestDb
  let ctx: ActionCtx
  let appId: string

  beforeAll(async () => {
    process.env.KAIDO_URL = "https://kaido.example"
    resetEnv()
    forgetInstallationTokens()
    setForgeFetch(async (url, init) => {
      calls.push({ url, authorization: init.headers.authorization })
      const found = answers.find(([pattern]) => pattern.test(url))
      return found
        ? Response.json(found[1])
        : Response.json({}, { status: 404 })
    })
    test = await createTestDb()
    const app = await makeApp(test.db)
    appId = app.id
    const admin = await makeAdmin(test.db)
    ctx = { db: test.db, admin, orgId: app.orgId, now: new Date() }
  })
  afterAll(async () => {
    setForgeFetch()
    process.env.KAIDO_URL = "http://localhost:3000"
    resetEnv()
    await test.close()
  })

  const run = async (name: string, input: object, as: ActionCtx = ctx) => {
    const action = actions.find((a) => a.name === name)!
    return (await executeAction(action, as, input)) as Record<string, never>
  }
  const stateOf = (url: string) => new URL(url).searchParams.get("state")!

  it("has no App to check before there is one", async () => {
    expect(await run("check_github_app", {})).toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    })
  })

  it("creates the App from a manifest, then installs it", async () => {
    const start = await run("connect_forge", {
      provider: "github",
      returnTo: "/apps/x/repositories",
    })
    expect(start).toMatchObject({ ok: true, step: "create_app" })
    const manifest = JSON.parse(start.manifest as string)
    expect(manifest).toMatchObject({
      public: true,
      redirect_url: "https://kaido.example/api/forge/github/manifest",
      hook_attributes: {
        url: "https://kaido.example/api/forge/github/webhook",
      },
      default_permissions: {
        contents: "write",
        checks: "read",
        workflows: "write",
      },
    })

    const state = stateOf(start.url as string)
    const other = await makeAdmin(test.db)
    expect(
      await finishManifest(test.db, { code: "good", state, userId: other.id }),
    ).toMatchObject({ ok: false })
    const done = await finishManifest(test.db, {
      code: "good",
      state,
      userId: ctx.admin.id,
    })
    expect(done).toMatchObject({ ok: true })
    const app = await test.db.githubApp.findUniqueOrThrow({
      where: { id: "install" },
    })
    expect(app.privateKeyBox).not.toContain("PRIVATE KEY")
    expect(
      secretBox("github-app:webhook-secret").open(app.webhookSecretBox),
    ).toBe("whsecret")

    // The state works once.
    expect(
      await finishManifest(test.db, {
        code: "good",
        state,
        userId: ctx.admin.id,
      }),
    ).toMatchObject({ ok: false })
    const install = done.ok ? done.url : ""
    expect(install).toContain("/apps/kaido-acme/installations/new?state=")
    expect(
      await takeState(test.db, stateOf(install), ctx.admin.id),
    ).toMatchObject({ orgId: ctx.orgId, returnTo: "/apps/x/repositories" })
  })

  it("connects an installation GitHub confirms, and links a repository", async () => {
    expect(await run("list_forge_connections", {})).toMatchObject({
      installations: [{ id: "99", account: "acme" }],
    })
    expect(
      await run("connect_forge", {
        provider: "github",
        installationId: "12345",
      }),
    ).toMatchObject({ ok: false, code: "NOT_FOUND" })
    const connected = await run("connect_forge", {
      provider: "github",
      installationId: "99",
    })
    expect(connected).toMatchObject({ ok: true, step: "connected" })
    const connectionId = connected.connectionId as string

    calls.length = 0
    const input = { app: appId, connectionId, repository: "acme/web" }
    expect(await run("add_repository", input)).toMatchObject({
      ok: true,
      sync: "webhook",
      missing: ["pull_requests", "contents", "checks", "statuses", "workflows"],
    })
    const { id: repositoryId } = await test.db.repo.findFirstOrThrow()
    expect(
      await run("check_repository_access", { repositoryId }),
    ).toMatchObject({
      ok: true,
      missing: expect.arrayContaining(["workflows"]),
      note: expect.stringContaining("cannot merge pull requests that change"),
    })
    // The App signs as itself to mint a token, then the token is used.
    const jwt = calls[0]!.authorization!.replace("Bearer ", "")
    const [head, body, signature] = jwt.split(".")
    expect(
      createVerify("RSA-SHA256")
        .update(`${head}.${body}`)
        .verify(publicKey, signature!, "base64url"),
    ).toBe(true)
    expect(calls.at(-1)?.authorization).toBe("Bearer ghs_x")
    expect(await run("add_repository", input)).toMatchObject({
      ok: false,
      code: "CONFLICT",
    })
    expect(await test.db.repo.findFirst()).toMatchObject({
      baseBranch: "trunk",
      // The App lacks what a fix needs.
      fixingEnabled: false,
    })
    expect(await run("disconnect_forge", { connectionId })).toMatchObject({
      ok: false,
      code: "CONFLICT",
    })
  })

  it("says what the App lacks, what that costs and where to add it", async () => {
    const { APP_EVENTS, APP_PERMISSIONS } = await import("./github/app")
    const about = {
      slug: "kaido-acme",
      owner: { login: "acme", type: "Organization" },
      events: [...APP_EVENTS] as string[],
      permissions: { ...APP_PERMISSIONS } as Record<string, string>,
    }
    const answer: [RegExp, unknown] = [/api\.github\.com\/app$/, about]
    answers.push(answer)
    const page =
      "https://github.com/organizations/acme/settings/apps/kaido-acme/permissions"
    const app = "Kaido acme"
    expect(await run("check_github_app", {})).toEqual({
      ok: true,
      app,
      complete: true,
      missing: [],
      page,
    })

    about.events = ["issues", "issue_comment", "pull_request", "status"]
    about.permissions = { ...APP_PERMISSIONS, contents: "read" }
    delete about.permissions.workflows
    const lacks = await run("check_github_app", {})
    expect(lacks).toMatchObject({ ok: true, complete: false, page })
    expect(lacks.missing).toMatchObject([
      { kind: "permission", name: "contents", level: "write" },
      { kind: "permission", name: "workflows", level: "write" },
      { kind: "event", name: "check_suite", level: null },
      { kind: "event", name: "push", label: "Push" },
    ])

    // Not known is not the same as missing.
    answer[1] = { slug: "kaido-acme" }
    expect(await run("check_github_app", {})).toMatchObject({
      ok: false,
      code: "UNAVAILABLE",
    })
    answers.pop()
    expect(await run("check_github_app", {})).toMatchObject({ ok: false })
  })

  it("turns fixing on for a new repository, with its workflows protected", async () => {
    useFakes()
    try {
      const { id: connectionId } =
        await test.db.forgeConnection.findFirstOrThrow()
      const added = await run("add_repository", {
        connectionId,
        repository: "acme/new",
      })
      expect(added).toMatchObject({ ok: true, fixing: true })
      const where = { id: added.repositoryId as string }
      expect(await test.db.repo.findUnique({ where })).toMatchObject({
        fixingEnabled: true,
        strategy: "pr",
        protectedPaths: expect.arrayContaining([".github/**"]),
      })
      await test.db.repo.delete({ where })
    } finally {
      resetOverrides()
    }
  })

  it("lists what a connection reaches, and what is linked", async () => {
    const { id: connectionId } =
      await test.db.forgeConnection.findFirstOrThrow()
    const app = await test.db.app.findUniqueOrThrow({ where: { id: appId } })
    calls.length = 0
    expect(await run("list_available_repositories", { connectionId })).toEqual({
      ok: true,
      truncated: false,
      accessUrl: "https://github.com/apps/kaido-acme/installations/new",
      // Archived ones are left out; names match whatever their case.
      repositories: [
        { fullName: "acme/api", private: false, added: [] },
        {
          fullName: "acme/Web",
          private: true,
          added: [
            {
              repositoryId: expect.any(String),
              sameConnection: true,
              apps: [{ id: appId, slug: app.slug }],
            },
          ],
        },
      ],
    })
    expect(calls.at(-1)?.authorization).toBe("Bearer ghs_x")

    const elsewhere = await makeApp(test.db)
    calls.length = 0
    expect(
      await run(
        "list_available_repositories",
        { connectionId },
        { ...ctx, orgId: elsewhere.orgId },
      ),
    ).toMatchObject({ ok: false, code: "NOT_FOUND" })
    expect(calls).toEqual([])
  })

  it("returns the forge's failure when it cannot list", async () => {
    const connection = await test.db.forgeConnection.create({
      data: { orgId: ctx.orgId!, provider: "forgejo", label: "broken" },
    })
    const input = { connectionId: connection.id }
    // No address or token to sign in with.
    expect(await run("list_available_repositories", input)).toMatchObject({
      ok: false,
      code: "UNAVAILABLE",
    })
    await test.db.forgeConnection.update({
      where: { id: connection.id },
      data: {
        baseUrl: "https://forge.example",
        tokenBox: secretBox(`forge-token:${connection.id}`).seal("t"),
      },
    })
    // The fake answers 404 for a path it does not know.
    expect(await run("list_available_repositories", input)).toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    })
    await test.db.forgeConnection.delete({ where: { id: connection.id } })
  })

  it("connects a Forgejo server with a token it seals", async () => {
    const connected = await run("connect_forge", {
      provider: "forgejo",
      baseUrl: "https://forge.example/",
      token: "secret-token",
    })
    const connectionId = connected.connectionId as string
    const row = await test.db.forgeConnection.findUniqueOrThrow({
      where: { id: connectionId },
    })
    expect(row.baseUrl).toBe("https://forge.example")
    expect(row.tokenBox).not.toContain("secret-token")
    const linked = await run("add_repository", {
      app: appId,
      connectionId,
      repository: "acme/lib",
    })
    expect(linked).toMatchObject({
      ok: true,
      sync: "webhook",
      missing: [],
      fixing: false,
    })
    const listed = await run("list_repositories", { app: appId })
    expect(listed.repositories).toMatchObject([
      { fullName: "acme/web", fixingAvailable: true },
      {
        fullName: "acme/lib",
        fixingAvailable: false,
        url: "https://forge.example/acme/lib",
      },
    ])
  })

  it("keeps to the current organization and to idle repositories", async () => {
    const repo = await test.db.repo.findFirstOrThrow()
    const elsewhere = await makeApp(test.db)
    expect(
      await run(
        "remove_repository",
        { repositoryId: repo.id },
        { ...ctx, orgId: elsewhere.orgId },
      ),
    ).toMatchObject({ ok: false, code: "NOT_FOUND" })
    // Another organization's app can use neither way round.
    expect(
      await run("link_repository", {
        app: elsewhere.id,
        repositoryId: repo.id,
      }),
    ).toMatchObject({ ok: false, code: "NOT_FOUND" })
    expect(
      await run(
        "link_repository",
        { app: elsewhere.id, repositoryId: repo.id },
        { ...ctx, orgId: elsewhere.orgId },
      ),
    ).toMatchObject({ ok: false, code: "NOT_FOUND" })
    const issue = await makeIssue(test.db, { appId })
    const fix = await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
    })
    const unlink = { app: appId, repositoryId: repo.id }
    const remove = { repositoryId: repo.id }
    expect(await run("unlink_repository", unlink)).toMatchObject({
      code: "CONFLICT",
    })
    expect(await run("remove_repository", remove)).toMatchObject({
      code: "CONFLICT",
    })
    await test.db.fixRun.update({
      where: { id: fix.id },
      data: { state: "merged" },
    })
    // Unlinking keeps the repository and its history.
    expect(await run("unlink_repository", unlink)).toMatchObject({ ok: true })
    expect(await test.db.fixRun.count({ where: { repoId: repo.id } })).toBe(1)
    expect(await run("remove_repository", remove)).toMatchObject({ ok: true })
  })

  it("only returns to a path on this install", () => {
    expect(safeReturnTo("/apps/new?step=3")).toBe("/apps/new?step=3")
    for (const bad of ["//evil.example", "/\\evil", "https://x.example", "a"]) {
      expect(safeReturnTo(bad)).toBeNull()
    }
  })
})
