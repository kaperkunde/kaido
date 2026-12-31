import { appVitestConfig } from "@kaperkunde/config/vitest"

export default appVitestConfig({
  root: import.meta.dirname,
  include: ["{lib,test,components,app}/**/*.test.{ts,tsx}"],
  overrides: {
    test: {
      // PGlite starts once per file, and migrates where no copy is kept yet.
      testTimeout: 30_000,
      hookTimeout: 60_000,
      exclude: ["**/node_modules/**", "**/.next/**", "**/*.int.test.ts"],
      env: {
        DATABASE_URL: "postgresql://unused:unused@127.0.0.1:1/unused",
        KAIDO_SCHEDULER: "off",
        KAIDO_EMBEDDINGS_PROVIDER: "fake",
        KAIDO_URL: "http://localhost:3000",
      },
    },
  },
})
