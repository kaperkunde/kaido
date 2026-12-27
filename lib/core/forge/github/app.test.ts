import { generateKeyPairSync } from "node:crypto"

import { afterEach, beforeEach, expect, it } from "vitest"

import { secretBox } from "@/lib/core/security/secrets"
import type { GithubApp } from "@/lib/generated/prisma/client"

import { setForgeFetch } from "../http"
import {
  forgetInstallationTokens,
  installationToken,
  readGithubGrant,
  workflowToken,
} from "./app"

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
})
const app = {
  appId: "1",
  slug: "kaido-test",
  ownerLogin: "acme",
  htmlUrl: "https://github.com/apps/kaido-test",
  privateKeyBox: secretBox("github-app:private-key").seal(privateKey),
} as GithubApp

let permissions: Record<string, string>
let type: string | undefined
let minted: Record<string, unknown>[]

beforeEach(() => {
  permissions = { contents: "write", metadata: "read", workflows: "write" }
  type = "Organization"
  minted = []
  forgetInstallationTokens()
  setForgeFetch(async (url, init) => {
    if (url.endsWith("/access_tokens")) {
      minted.push(JSON.parse(String(init.body)))
      const expires_at = new Date(Date.now() + 3_600_000).toISOString()
      return Response.json({ token: `ghs_${minted.length}`, expires_at })
    }
    const account = { login: "acme", ...(type ? { type } : {}) }
    return Response.json(
      url.endsWith("/app")
        ? { slug: "kaido-new", owner: account }
        : { id: 99, account, permissions },
    )
  })
})
afterEach(() => setForgeFetch())

it("signs in without the permission for workflow files", async () => {
  expect(await installationToken(app, "99")).toMatchObject({
    token: { permissions },
  })
  expect(minted).toEqual([
    { permissions: { contents: "write", metadata: "read" } },
  ])
})

it("asks for it anew each time, for one repository", async () => {
  expect(await workflowToken(app, "99", "web")).toMatchObject({
    token: "ghs_1",
  })
  expect(await workflowToken(app, "99", "web")).toMatchObject({
    token: "ghs_2",
  })
  expect(minted[0]).toEqual({
    repositories: ["web"],
    permissions: {
      contents: "write",
      pull_requests: "write",
      metadata: "read",
      workflows: "write",
    },
  })
  permissions = { contents: "write" }
  expect(await workflowToken(app, "99", "web")).toEqual({
    ok: true,
    token: null,
  })
  expect(minted).toHaveLength(2)
})

it("knows the pages where a person gives it", async () => {
  const pages = async (htmlUrl = app.htmlUrl) => {
    const grant = await readGithubGrant({ ...app, htmlUrl }, "99")
    return grant.ok && [grant.appPage, grant.installationPage]
  }
  const org = "https://github.com/organizations/acme/settings"
  expect(await pages()).toEqual([
    `${org}/apps/kaido-new/permissions`,
    `${org}/installations/99`,
  ])
  type = "User"
  expect(await pages("https://git.example/github-apps/kaido-test")).toEqual([
    "https://git.example/settings/apps/kaido-new/permissions",
    "https://git.example/settings/installations/99",
  ])
  type = undefined
  expect(await pages()).toEqual([
    app.htmlUrl,
    `${app.htmlUrl}/installations/new`,
  ])
})
