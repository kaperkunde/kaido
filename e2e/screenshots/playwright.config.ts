import path from "node:path"

import { appPlaywrightConfig } from "@kaperkunde/config/playwright"
import { defineConfig } from "@playwright/test"

import { ENV_NAMES } from "@/lib/env"

/** `pnpm screenshots`, which sets DATABASE_URL and KAIDO_URL. Not a test. */

const root = path.join(import.meta.dirname, "..", "..")
const artifacts = path.join(root, "e2e", ".artifacts")
const baseURL = process.env.KAIDO_URL

export default defineConfig(
  appPlaywrightConfig({
    testDir: import.meta.dirname,
    testMatch: "pages.ts",
    outputDir: path.join(artifacts, "screenshots"),
    globalSetup: path.join(import.meta.dirname, "seed.ts"),
    reporter: "list",
    // The pages only read.
    fullyParallel: true,
    workers: undefined,
    // The first visit of a page compiles it.
    timeout: 120_000,
    projects: [390, 1280].map((width) => ({
      name: String(width),
      use: { viewport: { width, height: width === 390 ? 844 : 900 } },
    })),
    use: {
      baseURL,
      storageState: path.join(artifacts, "admin.json"),
      reducedMotion: "reduce",
      trace: "off",
      screenshot: "off",
    },
    webServer: {
      command: `pnpm exec next dev --port ${new URL(baseURL ?? "").port}`,
      cwd: root,
      url: `${baseURL}/sign-in`,
      timeout: 120_000,
      env: {
        // Empty beats a developer's .env: the demo reaches nothing outside.
        ...Object.fromEntries(ENV_NAMES.map((name) => [name, ""])),
        DATABASE_URL: process.env.DATABASE_URL ?? "",
        KAIDO_URL: baseURL ?? "",
        KAIDO_EMBEDDINGS_PROVIDER: "fake",
        KAIDO_SCHEDULER: "off",
      },
    },
  }),
)
