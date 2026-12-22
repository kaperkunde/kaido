# Contributing

Node 24, pnpm 10.33, Postgres 17 (or 16) with pgvector.

```bash
pnpm install
cp .env.example .env   # set DATABASE_URL; KAIDO_EMBEDDINGS_PROVIDER=fake is fine
pnpm db:migrate:deploy
pnpm dev               # the log prints the setup token for /setup
```

Before a pull request, run the gate in CLAUDE.md. ARCHITECTURE.md says where
things go.
