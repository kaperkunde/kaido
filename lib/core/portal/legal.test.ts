import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { legalLinks, loadLegalDoc } from "@/lib/core/portal/legal"
import { resetEnv } from "@/lib/env"

const branding = {
  name: "Acme",
  logoUrl: null,
  primaryColor: "#2a56c6",
  footerLabel: null,
  footerUrl: null,
  termsUrl: "https://example.org/terms",
  privacyUrl: null,
}

let docsRoot: string
beforeAll(async () => {
  docsRoot = await mkdtemp(path.join(tmpdir(), "kaido-legal-"))
  await mkdir(path.join(docsRoot, "kaido"))
  await writeFile(
    path.join(docsRoot, "kaido", "terms.md"),
    "# A fixture\n\nFixture body.\n",
  )
})
afterAll(async () => {
  delete process.env.KAIDO_LEGAL
  resetEnv()
  await rm(docsRoot, { recursive: true, force: true })
})

const mode = (value: string) => {
  process.env.KAIDO_LEGAL = value
  resetEnv()
}

describe("legal", () => {
  it("links out by default and renders nothing", async () => {
    mode("links")
    expect(legalLinks(branding)).toEqual({
      terms: "https://example.org/terms",
      privacy: null,
    })
    expect(await loadLegalDoc("terms", { docsRoot })).toBeNull()
  })

  it("renders the documents when switched on, and copes without them", async () => {
    mode("kaperkunde")
    expect(legalLinks(branding).privacy).toBe("/legal/privacy")
    expect(await loadLegalDoc("terms", { docsRoot })).toMatchObject({
      sourcePath: "kaido/terms.md",
      body: expect.stringContaining("Fixture body."),
    })
    expect(await loadLegalDoc("privacy", { docsRoot })).toBeNull()
    expect(await loadLegalDoc("../x", { docsRoot })).toBeNull()
    // No @kaperkunde/legal-docs installed here.
    expect(await loadLegalDoc("terms")).toBeNull()
  })
})
