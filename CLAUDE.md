# Working in this repo

Kaido: self-hosted support for small dev teams.

## Find your way

ARCHITECTURE.md holds the why of each area and is far too long to read whole.
Pick the area below, then read only the sections named there
(`grep -n '^## ' ARCHITECTURE.md` gives their lines). Its "Layout" and "Actions:
one definition, two doors" are short and hold for every change.

Most files in `lib/core` open with a comment that says what they do. Search in
`fix/machine.ts`, `pulls/run.ts` and `prisma/schema.prisma` and read a range:
each has thousands of lines.

Each area: its folder, where to start in it, and its sections.

- **Reports coming in**: `lib/core/intake`, `ingest.ts`, `match.ts`,
  `logs.ts`. "Duplicates", "Log files of a report"
- **Rules and instructions of the team**: `lib/core/rules`, `history.ts`.
  "Instructions for the fixer"
- **Who is trusted**: `lib/core/trust`, `evaluate.ts`, `verdict.ts`. "Trusted
  requesters", "Problems with Kaido itself"
- **Triage** (the AI issue reviewer): `lib/core/review`, `run.ts`, `prompt.ts`,
  `execute.ts`, by a session `sessions.ts`. "Who judges a report", "Comments, severity and abandoning",
  "When the model cannot be asked"
- **Issues**: `lib/core/issues`, `query.ts`, `detail.ts`, `manage.ts`.
  "Confidential issues"
- **State of an issue or pull request**: `lib/core/state`, `types.ts`,
  `issue.ts`, `pull.ts`. "One state, one owner"
- **Cards and their buttons**: `lib/core/cards`, `types.ts`, `issue.ts`,
  `pull.ts`. "The card", "What a person is asked", "Few taps"
- **Chat and comments**: `lib/core/chat`, `talk.ts`, `comment.ts`. "Chat and
  comments"
- **Fix runs**: `lib/core/fix`
  - The steps of a run: `machine.ts`, `store.ts`. "Several fixes at once",
    "Sessions that wait and go on", "Protected files", "Red/green"
  - What a session is told: `task.ts`, `instructions.ts`. "Instructions for the
    fixer", "What a task has beside the reports"
  - What a session asks or reports: `ask.ts`, `access.ts`, `findings.ts`,
    `companion.ts`, `message-call.ts`, `lib/core/session-mcp.ts`. "How a session asks",
    "When a session cannot call Kaido", "What a
    session asks for while it works", "When a session stops on a permission",
    "What stood in a fixer's way", "A change in another repository"
  - What a session reads of Kaido: `read-call.ts`, `kaido-view.ts`. "What a
    session reads of Kaido"
  - Session providers: `claude-sessions.ts`, `choose.ts`, `usage.ts`. "Out of
    usage"
  - Checks: `failures.ts`, `free-machine.ts`, `restart.ts`, `outside.ts`.
    "Checks that wait for a machine", "Checks that were cancelled", "Checks that
    fail for a reason outside the code"
- **Pull requests**: `lib/core/pulls`, `list.ts`, `care.ts`, `run.ts`,
  `merge.ts`, `opinion.ts`. "Open pull requests", "The fixer on pull requests",
  "Kaido's opinion on a pull request"
- **Merges tested together**: `lib/core/batches`, `run.ts`. "Merges that are
  tested together"
- **Main branches**: `lib/core/main`, `checks.ts`, `issue.ts`. "Main branches"
- **Branches that are over or left**: `lib/core/branches`, `clean.ts`, `left.ts`.
  "Branches"
- **Outages**: `lib/core/outages`, `raise.ts`, `kuma.ts`. "Outages"
- **Repositories a session reads**: `lib/core/repos`, `reads.ts`. "Repositories a
  fix may read"
- **GitHub and Forgejo**: `lib/core/forge`, `adapters.ts`, `inlet.ts`,
  `outlet.ts`. "Seams between areas"
- **PCP**: `lib/core/pcp`, `connection.ts`, `calls.ts`. "Tools of a connected PCP"
- **Portal and reporters**: `lib/core/portal`, `submit.ts`, `status.ts`. "Status
  pages", "Reporters who are signed in"
- **Mail**: `lib/core/admin-mail`, `events.ts`, `find.ts` to admins,
  `lib/core/notify/send.ts` to watchers. "Mail to admins"
- **Apps**: `lib/core/apps`, `apps.ts`, `live.ts`. "Removing an app"
- **Scheduled work and jobs**: `lib/core`, `scheduler.ts`, `runner.ts`

What an area shows has the same name, or nearly, in `lib/core/actions`,
`lib/actions`, `components` and `lib/strings`.

### Adding something

- **An admin action**: `defineAction` in `lib/core/actions/<area>.ts` and in that
  file's `actions`; bind it in `lib/actions/<area>.ts`. A new area also goes into
  `lib/core/actions/registry.ts`. List the tool in `docs/mcp.md`. Run
  `lib/core/actions/registry.test.ts`.
- **A screen**: `app/(admin)/<path>/page.tsx` reads with `runQuery`; its parts go
  in `components/<area>`, its words in `lib/strings/<area>.ts` ("Copy"), its
  address in `lib/core/urls.ts` ("Reserved") and, for the menu, in
  `components/shell/nav.ts`.
- **A column or table**: `prisma/schema.prisma`, a new folder in
  `prisma/migrations`, then `pnpm db:generate`. Read "Database" first: the
  release before still runs on the new schema.
- **A setting from the environment**: `lib/env.ts`, `.env.example`, both compose
  files and `docs/self-hosting.md`. Run `test/env-example.test.ts`.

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
