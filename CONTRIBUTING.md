# Contributing

Node 24, pnpm 10.33, Postgres 17 (or 16) with pgvector.

```bash
pnpm install
cp .env.example .env   # set DATABASE_URL; KAIDO_EMBEDDINGS_PROVIDER=fake is fine
pnpm db:migrate:deploy
pnpm dev               # the log prints the setup token for /setup
```

Before a pull request, run what CLAUDE.md lists under "Before pushing".
CLAUDE.md says where things are, and which sections of ARCHITECTURE.md are about
them.

## Changelog

A change that users notice adds one file, `changelog/<YYYY-MM-DD>-<topic>.md`,
with one list item (`- What changes for them.`). Leave `CHANGELOG.md` alone:
entries added there at the same place make every other open pull request
conflict.

At a release, move them to the top of that version's list in `CHANGELOG.md`,
newest first, and delete the files:

```bash
ls -r changelog/*.md | xargs cat
```
