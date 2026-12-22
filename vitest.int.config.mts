import { appVitestConfig } from "@kaperkunde/config/vitest"

// Against a real Postgres with pgvector, already migrated: DATABASE_URL.
export default appVitestConfig({
  root: import.meta.dirname,
  include: ["{lib,test}/**/*.int.test.ts"],
  overrides: {
    test: {
      fileParallelism: false,
      env: { KAIDO_SCHEDULER: "off", KAIDO_EMBEDDINGS_PROVIDER: "fake" },
    },
  },
})
