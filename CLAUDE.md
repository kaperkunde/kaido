# Working in this repo

Kaido: self-hosted support for small dev teams. Read ARCHITECTURE.md.

## Rules

- **The repo is public (MIT).** No host names, secrets or private services.
- **Every admin action is one registry action**, served to the UI and to MCP.
- **`lib/core` is framework-free** and takes the database as an argument.
- **Expected failures are returned** (`Result` from `@kaperkunde/next-kit`);
  throw only for bugs and failures on the way.
- **Report text is untrusted.** Show it as plain text; put it in a prompt only
  through `quoteUntrusted()`. Logs never hold secrets or addresses.
- **PCP is an enhancement, never required.** Everything works without one. When
  none is connected its features are absent, not empty or failing: no card, MCP
  tool or line in a task names it. Only the place to connect one does. Test both
  cases, with and without.
- **Screens work at 390 px**: cards instead of tables, 44 px targets.
- **Tests sit next to the code**, on PGlite (`test/db.ts`) with the fakes in
  `test/`.
- **A changelog entry is a new file**, `changelog/<date>-<topic>.md`, never a
  line in `CHANGELOG.md`, where parallel changes conflict (CONTRIBUTING.md).
- **Shared files** (root config, `prisma/`, `lib/server`, `lib/core/contracts`,
  `components/shell`, `components/shared`, `test/`) change on their own, not
  as a side effect of a feature.

## Before pushing

```bash
pnpm lint && pnpm format:check && pnpm typecheck
pnpm test <files or folders>   # the tests your change is likely to break
```

Add `pnpm build` when you change routes, config or dependencies. CI runs all of
it, with the full suite, on every pull request: do not run that here as well,
least of all on an untouched `main`. After a merge that only solved conflicts,
test what they touched.

To look at a screen you changed, run `pnpm screenshots [paths]`: it seeds a new
database (`test/demo.ts`) and photographs the pages at 390 and 1280 px into
`e2e/.artifacts/screenshots`. In a cloud session it needs no setup. Where a
screen needs other data, add it to the seed.

When you change `prisma/` or raw SQL, also run `pnpm test:int:local [files]`. In
a cloud session it needs no setup: it installs and starts what is missing and
migrates a new database. `pnpm test:int` is the same tests on a migrated
Postgres with pgvector in `DATABASE_URL`.
