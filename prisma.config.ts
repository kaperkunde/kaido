import { defineConfig } from "prisma/config"

// The Prisma CLI reads this. `generate` needs no database, so a missing
// DATABASE_URL only matters to the migrate commands.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: {
    url:
      process.env.DATABASE_URL ??
      "postgresql://kaido:kaido@localhost:5432/kaido",
  },
})
