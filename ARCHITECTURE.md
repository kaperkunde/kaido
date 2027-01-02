# Architecture

One Next.js app, one Postgres (with pgvector). Scheduled work runs in the same
process.

This is a reference: read the sections you need, not the whole. CLAUDE.md lists
them by area, each with the code it is about.

## Layout

| Where                | What                                                       |
| -------------------- | ---------------------------------------------------------- |
| `app/(admin)`        | The admin's pages, in Kaido's look                         |
| `app/(public)`       | Support home and portals, in the install's branding        |
| `app/api`, `app/mcp` | Inbound API, forge webhooks, auth, health, MCP endpoints   |
| `components`         | `shell`, `shared`, then one folder per area                |
| `lib/core`           | The domain. No Next or React: tests, MCP and cron drive it |
| `lib/actions`        | Server actions (`"use server"`)                            |
| `lib/server`         | Sessions, the action binding, start-up                     |
| `prisma`             | Schema and migrations                                      |
| `test`               | PGlite database, factories, fakes, demo data               |
| `e2e/screenshots`    | `pnpm screenshots`: the pages with the demo data           |

## Actions: one definition, two doors

An admin action is written once with `defineAction` in
`lib/core/actions/<area>.ts` and exported in that file's `actions`. It is then

- an MCP tool (`lib/core/mcp.ts`; each tool also takes an optional
  `organization` slug, so no action may name an input so), and
- a server action: `formAction` or `callAction` (`lib/server/action.ts`),
  exported from `lib/actions/<area>.ts`.

A call over MCP that is refused is logged as `[mcp] call refused`, with the tool
and the error code, never with its words or arguments: they can hold data. What
throws is logged as `[mcp] tool failed`.

Pages read with `runQuery`. `lib/core/actions/registry.test.ts` fails when an
action is missing from either door.

Public forms (portal, sign-in, consent) are plain server actions in
`lib/actions` and are not in the registry.

So are some admin steps: letting a session's tool call through
(`approveToolCallAction`), adding a trusted requester
(`confirmTrustedRequesterAction`), letting an API key vouch for reporters
(`trustApiKeyAction`), connecting a session provider
(`connectFixerProviderAction`), signing in the account it works on
(`startFixerLoginAction`, `finishFixerLoginAction`), allowing it private work
or use without a limit (`allowFixerProviderAction`) and having it make an
environment that reaches Kaido (`makeFixerEnvironmentAction`). They take an admin's
browser, so they must not become MCP tools. An admin's own password (`changePasswordAction`) is left out for the same
reason.

## Duplicates

- A report whose text an open or recently closed issue of the app already holds
  joins it without a model (`lib/core/intake/exact.ts`). Only whitespace, line
  endings and Unicode form are set aside: `report_text_key`, a function in the
  database, with an expression index. It takes the vector of the report it
  repeats. A trusted request keeps its own issue, flagged.
- A copy is not news: it asks for no new review and does not send a fix run's
  issue back to the reviewer (`hasNews`).
- One report sent twice is another matter: an app's `Idempotency-Key`
  (`Report.sendKeyHash`) makes the second try answer as the first. It is checked
  again under the app's intake lock.
- Software people run themselves has no key. Its reports
  (`lib/core/portal/api.ts`) go through `submitReport` like the portal's form:
  the same rules and limits, and nothing the sender says is vouched for. It has
  a switch of its own (`App.portalKeyless`) besides the portal's. Until such a
  report's address is confirmed, a fix waits for a person (`Report.keyless`,
  `review/execute.ts`), and the answer is the same for every address, listed or
  blocked. One that joins after the fix was decided stays out of the session's
  task until then, or until a person decides on a fix again
  (`fix/keyless.ts`); the issue says so. The form and these reports have the
  same limits, each counted apart.
- Limits a flood must not reset have a key ending in `:*`
  (`lib/core/portal/shared.ts`): the store never drops those, so there may only
  be a few thousand.
  Its `Idempotency-Key`s are kept apart from those of keyed apps.
- Other reports are compared by their vectors (`intake/match.ts`).
  `embeddings/client.ts` calls `/embeddings` itself until `@kaperkunde/ai`
  publishes its client.

- Triage judges whether a closed issue it finds a duplicate of is really done.
  That needs exactly the same change asked for: one that asks for more or
  something else, or where triage cannot tell, stays an issue of its own with a
  decision of its own (`REVIEWER_BRIEF`). If it is not done, `reopen` on the
  verdict opens that one again (`review/reopen.ts`) and closes the newer one
  into it. Triage gets the older one back, also where the fixer had it, unless
  a run's pull request still waits for a person.
- The newer one keeps its reports, and the older one gets copies with all that
  says who wrote them, so trust and approvals are judged as for any report.
  A copy's `forgeRef` names the first one (`trust/copies.ts`): what its author
  adds there later counts for the copy too. A confidential issue's reports are
  not copied into an open one.
- For a trusted report triage opens it again by itself. For anybody else's a
  person decides (`reopenNeedsPerson`) where a person closed it for another
  reason than fixed, where its fix is not merged (a run that is not over, or a
  pull request left open), and where it is a trusted request while
  `askUntrusted` or the app's `alwaysReviewFixes` is on, or the newer report was
  sent without a key and never confirmed, or a fixer filed the newer one and a
  fix for it would wait for a person (`findingNeedsPerson`). A change approved
  ahead for one repository does not count here. The card says which issue it is
  and how it was closed.
- However an issue is opened again, what was approved before does not count any
  more (`endApproval` in `fix/end.ts`): a pull request that is there waits for a
  person to merge it, and a run that ended goes on only after a new Fix.
- Outages and failing main branches open and close by themselves, so no verdict
  opens one.

## Log files of a report

- An app can send log files with a report (`lib/core/intake/logs.ts`), in the
  same request: so they are stored with it or not at all, and one sent again is
  no second case. They are JSON strings, which keeps them text.
- They stay with the team. They have a table of their own (`ReportLog`), so what
  copies or shows a report's text elsewhere (the forge, status pages, mails,
  webhooks) does not have them. A new reader has to ask for them by name.
- `scrub` takes secrets and addresses out before they are stored, not where they
  are shown: nobody needs the rest, and no reader can forget it.
- Triage is told their names and sizes only. A fix's task has the same and how to
  get one (`lib/core/fix/log-call.ts`): `GET /api/v1/logs/<id>` with the run's
  key, into a file that the session searches. It gives only the logs that the
  run's own task names, so a trusted run gets no stranger's.
- A trusted request's logs do go to its fixer, unlike its metadata: they are what
  the team sends them for. They are quoted as untrusted all the same.
- A session without a key (a reproducer, a short task, an install it cannot
  reach) is told that there are logs it cannot open.
- An admin opens one as plain text at `/api/logs/<id>`, never as a page of Kaido.
- They are deleted after 30 days, and with their report. A copy of a report on an
  issue that is opened again has copies, with the same end.
- What an app may hold is limited (`APP_LOGS_MAX`), apart for reports without a
  key, since anybody can send those. Past that the report is kept without logs.

## Trusted requesters

What a listed person asks for is fixed, whatever the AI issue reviewer would
have refused. Code in `lib/core/trust` decides who is trusted, never a model.

- A report counts when a signed GitHub `opened` delivery came from the issue's
  author, that account's numeric id is on the list, the issue was opened after
  an admin added them, and the stored text still matches the hash taken then
  (or a signed edit by the same account). A text too long to store whole never
  counts. A signed edit by anybody else ends it for good. Admins' own requests
  count too. Imported or polled issues, transferred ones, comments and Forgejo
  never do.
- A portal report counts when its address is on the list, it was sent after an
  admin added it, and the owner used the link mailed for that very report. The
  confirm page shows the text, since anybody can type an address. Until then the
  report is held, whatever the app accepts: nobody reviews, merges or closes it.
  An app's own word for an address (`emailTrusted`) never counts. Their name in
  verdicts, activity and prompts is the entry's label, never the address.
- A report through the API counts when its app said `reporterTrusted` with a key
  that an admin had allowed to by then (`ApiKey.trustedAt`), and that still may.
  The report keeps the key (`vouchedKeyId`) and the hash of its text. It counts
  in the key's own app only. A reply by the same reporter is what a comment is
  for an issue on GitHub: a person decides.
- A report an admin passes on for somebody (`file_report`) has channel `admin`
  and no `adminId`: it is not trusted, also when the address is on the list. An
  address an admin gives, there or with `add_watcher`, is mailed unconfirmed.
- The facts travel on the `Report` row from the delivery: a later read of the
  forge does not show who did what.
- The reviewer may ask, point to a duplicate that will be worked on or that it
  opens again, or hold it for an issue that will be worked on or for an open
  pull request. Anything else becomes a fix.
- The repository of that fix is the reviewer's choice, else the one the request
  was filed in, else the app's only one, else the only one of the app's that the
  trusted text names as owner/name (`repoNamed`). One beside a pull request, as
  in "acme/web#12", does not count. Else a person says.
- A comment or portal reply by the requester after opening is not trusted and not ignored: a
  person decides, before the review, the session and the merge. The same holds
  when anybody but Kaido closes the issue. A comment handled before its issue
  is stored pulls the issue in first, as a poll would. What an app posts under
  their name is not their comment: it answers no question and is read as somebody
  else's.
- Somebody else's report or comment is no reason to wait, but the reviewer reads
  it (`onlyTrustedWords`). The issue then gets no repository that needs a
  person's yes, and its fix ends in a pull request that a person merges.
- What Kaido suggests to a person about a trusted request is a pull request,
  so approving it cannot merge. A fix a person picks for it is a pull request
  too, unless they name a merge.
- The fixer's task holds only the trusted text, whole, and says to read nothing
  else that people wrote on GitHub. It may list open pull requests by number,
  branch and files, and read the code of those not from a fork. Trust is
  checked again when the run starts and before the merge; `.github/**` is
  protected. How many a person asks for is not limited.
- Confirming a proposed person looks their account up again by its id.
- With `Organization.askUntrusted` (on by default) everybody else's reports wait
  for a person before a fix, by code and not by the rules' text
  (`untrustedNeedsPerson` in `fix/origin.ts`). It is asked where a verdict takes
  effect and again when a run that waited in line starts. What a fixer filed
  counts by the reports it goes back to. Kaido's own reports, an outage or a
  failing main branch, are nobody's, until somebody replies to one or comments
  on its copy on the forge.
- What an issue's own fix session posts on the forge is neither the team's nor
  somebody else's word (`postedBySession` in `forge/inlet.ts`, kept as
  `Message.fixRunId`). It has to come through Claude's GitHub App, under the
  account of a trusted requester, while that session is at work. One that
  arrives later counts by the time the forge gives it, if the next thing the run
  noted is the end of that turn (`writtenAtWork`).
- A stranger's report that joins a trusted request neither stops its fix nor
  reaches the fixer. With the setting on, only the requester's own words answer a question on it
  or have it triaged again (`heardOn`), and only those reach a fixer that goes on
  with the answer.
- Triage's reasoning stays out of a fix's task where it names a repository that
  may be private and the one being fixed may be public (`namesPrivate`).
- A trusted request closes by itself only as already fixed. That it is no bug is
  for a person to decide, with closing recommended: a fix is never suggested
  right after a fixer found nothing to fix. Where the requester answers such a
  run, their words count for more: the reviewer judges again, and a fix or Hold
  is suggested, never closing. Their comment on the forge is stored for that.
- Reporter ids starting `admin:` belong to Kaido; the API refuses them.
- With no required checks named, the short wait for checks to appear starts
  again when the head commit changes (every merge run, trusted or not).

## Status pages

An issue's number can be guessed, so its public page opens only with the key in
its private link (`lib/core/portal/status-link.ts`), or for a signed-in admin.
Follow and +1 need the key too. It is made from the issue's id and
`KAIDO_AUTH_SECRET`, one for each issue, without an end. Give `statusPath` only
to who reported or follows the issue: right after sending, by mail, in the app's
webhook. Never put it on the forge or in the public API's answer.

## Reporters who are signed in

- A reporter's account is an address they proved, for every app at once
  (`lib/core/portal/account.ts`). It is never a `User`, as each of those is an
  admin: it has a cookie and a table of its own (`ReporterSession`), and
  `currentReporter` never stands in for `currentAdmin`.
- Confirming a report signs that browser in for a year, the first time the link
  is used only. Following an issue does not. Later a link by email does, once.
  Both pages name the address, and a link replaces the session of another
  address only where the person agreed to that (`maySignIn`): it may be a
  stranger's link.
- `/sign-in` serves admins and reporters, says the same for every address, and
  mails after it answered. Better Auth's own endpoints for a link, a password
  and changing one are closed: only Kaido's forms have the limits. Those count
  an IPv6 network (/64) as one, and tries for an address in counters that other
  traffic cannot push out (`lastingKey`, a fixed number of them). All
  mail a stranger can have sent to an address shares one limit (`mayMail`), but
  for an admin's sign-in links, which have their own (`mayMailAdmin`).
- Every `User` is created with a verified address (`lib/core/auth.ts`): Better
  Auth deletes the password of an unverified one at their first sign-in link.
- A signed-in reporter's report needs no confirming, except from an address on
  the list of trusted requesters: a session that old may not start a fix.
- An admin's own address counts the same on the report form (`signedInEmail`),
  where they are not signed in as a reporter too. It opens no "My issues".
- "My issues" lists what the address filed on the portal, or an admin passed on
  for it, once confirmed and only where the portal may show it (`ON_PORTAL`).
- A sign-in link also goes to an address no report of which was ever confirmed.
  Signing in with it proves the address, not who wrote the reports: those are
  listed apart (`listUnconfirmed`) and keep their trust, held ones too. Each is
  confirmed only by a link mailed for it, which "My issues" can send again after
  the first ran out; the session alone never does it, as it lasts too long.

## Mail to admins

- `lib/core/admin-mail` mails each admin a daily summary (on at first) and the
  events they turned on (`events.ts`, none at first). It is apart from
  `lib/core/notify`, which tells reporters and watchers about their issue. Both
  send with `sendMail`, over `@kaperkunde/mail`, and so does Better Auth: it has
  no mail of its own.
- `find.ts` looks once a minute for what happened, in what is stored: nothing
  that closes an issue or merges a pull request has to say so. A new event is an
  id in `events.ts`, a source in `find.ts` and its words in
  `lib/strings/admin-mail.ts`. Its `key` makes that each admin hears of it once,
  also when it is found again.
- What has no moment of its own, such as that something needs a person, is
  compared with the last look (`AdminMailWatch`). The first look tells nothing.
- What is found in one minute goes to an admin in one mail. It has a scheduler
  job of its own, so a long pass of the fixer does not hold it up.
- An issue's title is read when the mail is sent, and a confidential one's is
  left out: mail passes other servers. So is that of its pull request, whoever
  opened it (`confidentialPulls` in `line.ts`): one that a person made is known
  by its title or branch, where that names the issue ("Kaido issue 12",
  "kaido-12") or its issue at the forge.
- Lists and numbers with links are `sections` of a `MailMessage`. The template
  of `@kaperkunde/mail` has none, so `lib/core/mail/sections.ts` puts them into
  what it renders. Text there is escaped like the rest: titles are untrusted.
- With several organizations a link goes through `/api/open`, which switches to
  the right one, as numbers are per organization.

## Confidential issues

- An admin or an agent files one with `confidential` (`create_request`,
  `file_report`, `report_kaido_problem`), for a security finding, or a person
  makes one so later or takes it off (`set_issue_confidential`,
  `lib/core/issues/confidential.ts`). Each way out reads `Issue.confidential`
  when something would leave, so a new way out has to ask it too.
- What was outside before stays there. It is written down at that moment
  (`Issue.confidentialLeft`) for the answer and the page; Kaido deletes nothing.
- It is not copied to the forge (`syncIssueToForge` refuses), has no status page
  and no link to one, and cannot be replied to by number through the API. No
  news is written on a forge issue it has, and a follow link mailed before no
  longer works. The app's webhook gets no title. Its number is in the pull
  request's title, so that a fix is worked on is told to admins alone, and once
  it is merged the others get a mail without the number (`keptBack`).
- It keeps an issue of its own. No report joins it, also not through one closed
  into it, and the reviewer is not shown it beside others: who joins an issue
  gets its news. A person may still close another into it, and only a person
  closes it into one that is not confidential.
- A fix is pushed like any other, so the change itself can be read there. The
  task says to be neutral in all that is pushed, the pull request has neither
  title nor note nor why a person is needed, and other sessions are told only
  its number. What its fixer files is confidential too. Sessions on its pull
  request get the same rule.
- It is never reproduced in a step of its own: a pushed test would show the hole
  before there is a fix. The test comes with the fix.
- A session that began before is told once (`toldConfidentialAt` on both kinds
  of run): now, or when it goes on. One that was writing a failing test stops,
  and a new one fixes it.

## Protected files

- Kaido never merges a change to one by itself, but for the workflow changes that
  the model finds fine (below). The tasks say what a session may change
  (`lib/core/fix/protected.ts`), Kaido's own checks see to the rest.
- Where a person wanted the work (a trusted request, a fix a person chose, or
  Merge pressed on a pull request), the session changes `.github/**` itself
  where the solution needs it, without asking. For a public report that the
  reviewer sent on, only a team comment allows it: a pushed workflow can run
  with secrets before anybody looked.
- Other protected files change only where the team or the trusted request asks
  for that change, and never in a pull request run. Those under `.env` never.
- A fix run that Kaido would merge (`merge_dev`) does not merge with a change to
  `.github/**`, also where `Repo.protectedPaths` leaves that out.
- With `Repo.judgeWorkflows` (on for new repositories, and only with
  `mergeWorkflows`) a workflow in a change is no reason for a person by itself:
  the reviewer's model reads what the change does
  (`lib/core/fix/workflow-judge.ts`) and says fine or person, with the reason. No
  list of kinds decides beforehand: bad code can stand in many places, and most
  workflow changes are plain work. It is asked in a `merge_dev` run that a person
  wanted, after a press of Merge, which then covers it, and for what Kaido may
  merge by the team's rule (`protectedIn` in `pulls/run.ts`).
- It sees the patches, all of each file under `.github` after the change, the
  changed scripts, and whether the scripts of a workflow deliver
  (`scriptsReach`). A person decides unasked only where it could not be shown the
  change: it is not readable or too large, or a workflow does not parse or has
  characters that YAML parsers read differently (`workflow-read.ts`). No answer
  is not fine. Each change is asked about once (`WorkflowJudgement`). Why a
  person is asked is in `outcome` and `protectedWhy`, and a press of Merge is the
  approval.
- With that switch on, what the fixer changes in a file that a workflow runs
  (`workflow-scripts.ts`) is judged the same way where the file or its step
  publishes, deploys or has secrets, whoever wanted the work. Found are files a
  step names, also through the root `package.json`, and what those run in turn
  (`workflow-follow.ts`, four files deep). What cannot be followed is `open`:
  any changed file that can be run may then be meant, or, where it is only a
  command of a shell (`"$RUNTIME" pull`), any that can be started by itself:
  not a module that only exports, JSX or a test. Text and pictures never count.
  A step of the pull request's own checks that has no secrets or rights to write
  counts only for the files it names itself: they ran before the merge with all
  that they have after it, and what tests load is the app, not a script.
- Without that switch any other pull request that changes `.github/**` merges only
  by a person's press, and none does where `Repo.mergeWorkflows` is off: then on
  GitHub. The press, or a change found fine, uses `workflowToken`
  (`lib/core/forge/github/app.ts`), made for that one call, and
  so does bringing the newest target branch into a late one's branch; the
  token for all else (`installationToken`) is minted without `workflows`.
- That a fix run's pull request waits for a person, for its protected files or
  only for the merge (`pr_open`, `pr_for_human`), says nothing about its checks.
  When those fail on the run's own last commit, the
  tick sends them back to its session (`checksOfWaiting` in `machine.ts`), as
  often as for any other run (`returns.ts`), and until then the card asks
  nothing (`repairsChecks`). It never merges after that, also when the protected
  change is gone (`strategy` "pr", `forPerson` in the timeline): the person is
  asked for the same approval again. Where they may not go back, `ciState` is
  "failed", the outcome says so, and "The fixer on pull requests" may try.
- `protectedFiles` and `protectedWhy` on both kinds of run are for the card. The
  reason is the session's (`Protected:` in its note), so untrusted.

## Problems with Kaido itself

`lib/core/trust/kaido.ts`: an admin's report about Kaido is a request for the
app with the slug `kaido`, one an install. The first report makes it, in the
oldest organization, never start-up or a migration, so nobody gets it unasked.
It starts without a repository: the owner connects a fork. The setup
wizard does not take it for the user's own first app.

## Removing an app

- `remove_app` deletes an app without issues or reports and archives any other
  (`App.archivedAt`). An archived app keeps its keys, links and settings, so
  `restore_app` only clears that field.
- Whatever lists apps, takes something in or starts work asks for a live app
  (`lib/core/apps/live.ts`; `appsUsing` and `usedBy` do). Its issues are off the
  open lists, triage and what waits for you, and still open by number, by naming the
  app, or under all and closed.
- It is refused while a fix is under way. A question that waits is kept, and
  asked again once the app is back.

## One state, one owner

- `lib/core/state` works out what an issue (`issue.ts`) or pull request
  (`pull.ts`) is at: state, reason, whose it is and who acts next. It is derived
  from what is stored on each read (`issueStates`), and nothing else decides it:
  lists, cards, counts, the badge, the pages and MCP all ask there. The stored
  `Issue.status` and `FixRun.state` stay what they were, but no screen shows them:
  the lists and pages of runs ask `runs.ts`, which says what the issue or pull
  request says as long as that one waits for the run, and else how it ended.
- Each kind of wait has a reason of its own, and the card's summary says what
  comes after it (`THEN`). A queued run whose repository has no free place is
  Waiting (`fix_limit`, from `fullRepos` in `lib/core/fix/places.ts`), and so is
  one that something stopped from starting (`cannot_start`).
- "In line" is only for a run that is queued, or that the next minute starts.
  Conflicts left for later (`leftTo` in `lib/core/pulls/care.ts`, the day's
  limit) are Waiting.
- The states are Triage, Needs you, Fixing, Waiting, On hold and Done. Waiting
  goes on by itself, On hold only by a person.
- Triage has an issue until a fix run for it starts (`Issue.fixerSince`), then
  the fixer keeps it, also once it is opened again. Moving it to another app
  gives it back. What picks issues for a review leaves the fixer's out.
- An issue with an open pull request is at what that one is at (`IssueState.pull`).
  A bot's pull request is the fixer's from the start; a person's is triage's
  until the fixer worked on it.
- `Issue.openedAt` says when an issue was last opened again or moved. A fix that
  ended before a move asks nothing any more, and a branch that was merged before
  the issue was opened again does not close it.
- One live run an issue (`lib/core/fix/live.ts`). One whose pull request is with
  a person is live, so Fix goes on with that run, its branch and pull request.
- A run that ends without solving its issue becomes a question
  (`lib/core/review/try-again.ts`). A question and the status that says so are
  one write (`lib/core/review/put-question.ts`).
- A merge closes the issue as fixed, unless something is left
  (`lib/core/fix/rest.ts`): the session's note answers `Part left:` with yes, or a
  change that the fix needs in another repository stayed on the run unfiled.
  Then the issue stays open with a question (`askAboutRest`). The first yes does
  not count for the rest, so nothing starts by itself; a new run's task quotes
  what was left. Only that yes or no counts, and all it can do is keep the issue
  open. `Still open:` says what is left: its first sentence stands ahead of the
  question, beside which the card has "No, close it". Where only a person can do
  all that is left, the note gives the steps under `By hand:`. Then no fix is
  suggested: the card shows the steps with "Done", which closes the issue, and
  "Leave it", which puts it on hold. Who waits for the issue goes on with the
  merged change (`merged` of `standingOf`), and is told of the step: waiting for
  the issue again after that waits for the step too. In a note without the
  answer, from before it was asked for, `Still open:` counts by its words. What a fix does without (`aside`) or has as
  an issue of its own holds nothing up.
- A person's hold (`Issue.heldAt`, `PullHold`, `lib/core/issues/hold.ts`) lies
  over what is there and changes none of it, so its end puts everything back. A
  hold behind another issue is a `Verdict` that waits, and no such hold.
  Whatever starts a session looks for a hold once more after it wrote that it
  starts, and a merge batch leaves out what is held each time it looks.
- Closing ends every run (`lib/core/fix/end.ts`), but one whose pull request is
  with a person.
- `lib/core/fix/repair.ts` looks once a minute for an issue whose status does
  not follow its runs, as settling a run can fail half-way. It also ends branches
  that were merged by hand, and sends on what a reporter answered the fixer. What
  goes on by itself does so before anybody is asked.
- `status` over MCP keeps what it said before there was a state: `open` where a
  pull request waits for a person (`lib/core/issues/old-status.ts`).

## The card

- `lib/core/cards` makes one `CardView` from an issue, a pull request or
  a failure on a main branch, with
  its question, its answers and the fixed row of buttons in their order.
  `components/cards/work-card.tsx` draws it, on every screen. Neither has another
  way to show what waits.
- One card for one piece of work. While an issue waits with its pull request, the
  issue's card has that one's question and buttons, and links to it. The list of
  pull requests that need you, its badge and the overview leave such a one out
  (`apart` and `onIssue` in `listOpenPulls`); `list_pull_requests` has it, marked.
- What waits for a person always has a question and an answer to it. Where
  nobody wrote one, Kaido's own words do, last a link to where it is settled.
- The summary (`threeOf`) has at most three sentences: what changes, then what is
  needed to decide (`lib/core/pulls/know.ts`), such as why a fix failed.
- Below the question stands why a person is asked and Kaido does not go on by
  itself (`CardView.whyYou`), never what the change does or how its checks went.
  It is worked out when the card is made, in `lib/core/pulls/why-you.ts` and
  `lib/core/review/why-you.ts`, from the settings and what was stored. A new
  reason to ask needs its line there and in `lib/strings/why-you.ts`; where a
  setting is the reason, the line links to it. MCP has it as `whyYou`.
- A step before a merge is asked about itself. Who names the step writes the
  question too (`Step` in `lib/core/pulls/hold.ts`).
- A button is an `Act`. `callOf` (`call.ts`) says which registry action it is, so
  the card, the chat and MCP do the same. The few that only a person's browser
  may do have none.
- A button that would do nothing now is left out, and one that is the answer
  already is not repeated. What protects something asks in a dialog after the
  press, with the reason the server wants back.
- Work that belongs in another repository has "Move to X" as its answer
  (`lib/core/issues/move.ts`). The issue goes to the app that uses it, with
  what an admin wrote. Where users of this app sent reports, those stay: a new
  issue is filed there, and this one waits for it. The fix there is always a pull
  request that a person merges. Where private work goes to a repository that is
  not known to be private, the person is told first (`acceptPublic`).
- An admin can move it unasked too, on the issue page or with `move_issue`, also
  to another repository of its own app: then the issue and all reports stay, and
  only the fix starts anew. `moveChoices` lists those with fixing off as well,
  so that the reason shows. What triage and the fixer suggest as a move
  (`movesTo`, `movesFor`) stays with other apps: within the app it is a fix.
- `lib/core/issues/private-words.ts` says whether what an issue holds was written
  out of sight of who reads a repository. Then the session is told to copy none
  of it, and a pull request does not get the issue's title or the fixer's note
  where that came from another private repository.
- The words are checked in code (`words.ts`): what a session or triage wrote is
  sent back once, then Kaido's own words take its place.

## Chat and comments

- A person's text about an issue or pull request is stored (`Message`) before
  anything is done with it (`lib/core/chat/talk.ts`). One that fails keeps it.
- What a person writes can move the issue, and so take its card to another list
  or off the page. So the open chats live above the page
  (`components/cards/chats.tsx`): each goes with its card, or stands alone in a
  corner until it is closed or the person leaves the page.
- The model that reads what the text asks for (`understand.ts`) gets that text,
  the state and the labels of the buttons, and no report, session or forge text
  but the open question, quoted. It picks one button or one of a few intents.
  Kaido then runs the registry action in the person's name. Merging, tools and
  whatever has a confirmation stay a press: the answer shows the button.
- Else whoever has the issue answers: triage by the model, which has no tools
  there, or the fixer's session, which gets it as a comment and replies with
  `answer_chat` or `KAIDO-REPLY:` (`session.ts`).
- Later runs of triage and the fixer read what was said (`saidBefore`). Only a
  person's words count as the team's. They take their room first and are never
  cut.
- What a person asks on a pull request without an issue belongs to its run
  (`Message.pullRunId`) until a session had it (`sentAt`). Until then the run
  gives it to its session, or starts one, before it ends or merges
  (`lib/core/pulls/unheard.ts`). While a merge waits for a fix run on its branch,
  so do these words. A run that ends without it says so in the chat.
- `add_comment` with `send` presses nothing. Triage or the fixer goes on, and on
  a pull request that no fixer has, triage answers in words.
- A comment starts nothing. It goes to the forge as a `ForgePost` row, which is
  sent until it is there. Each has a mark that is looked for before a second try,
  so none is posted twice. After its last try it is shown in the conversation,
  where a person can post it again. It stays in Kaido for a confidential issue,
  looked at again right before sending, and where it repeats what was written in
  private: a report from outside the forge, or words from another repository that
  is not public. Eight words in a row count as a quote. Four, or a whole private
  text of three, can be an everyday phrase: where anyone can read the comment,
  the person is asked first (`repeats`), before anything is saved.
- What people write on the forge comes in as a `Message` too, as information.
  Only what a trusted requester wrote themselves, not an app under their name, is
  a comment of the team. Nothing comes in from somebody the app has blocked.

## Open pull requests

- The screens and `list_pull_requests` read only `PullRequestSnapshot`, one row
  a repository, never the forge. `lib/core/pulls/read.ts` (its own scheduler
  area) refills a row every five minutes, every minute while checks run, and
  about two seconds after a GitHub `pull_request`, `check_suite` or `status`
  delivery (`readStaleSoon`, once for a burst). A failed read keeps the old
  list and waits ten minutes. One that a press of Merge got in stays ten
  minutes, shown as merged.
- GitHub is read with GraphQL, one request for 50 pull requests with their
  checks and conflicts, and one more for the descriptions of drafts. Apps made before the check events were asked for do not
  get them until their owner ticks them; the minute is the net.
- `lib/core/pulls/ready.ts` alone says whether one is ready to merge, or in a
  few words what it waits for and whether that is a person's move (`needsYou`),
  which is what the badge on the tab counts and the `needsYou` filter lists.
  One with failed checks or conflicts that no run works on is a person's move.
  A draft is not: `draft.ts` says why it is one, by fixed rules on its stored
  description (untrusted, quoted), a review, and the open pull requests in the
  snapshots of the organization. `dependency` only where something is named that
  is not known to be over, `author` only where work of the author is, else
  `unknown`. Checks of which only Renovate's own waiting time is open are
  `held`, not running.
- Kaido's own are known by the fix run's pull request number, or the App as
  author; never by a branch name or title alone. Links are built from the
  connection's host, not taken from an answer.
- `triage.ts` sorts the same list by whose move it is, for an agent that goes
  through many with a person. `routine` is only what Kaido's opinion recommends
  on this commit and nothing else speaks against: forks, reviews, files under
  `.github`, holds and what builds on another open one are a `decision`. It also
  says why the rule left one alone, by the same checks as `care.ts`.
  One whose issue is confidential, or closed for another reason than being
  fixed, is a `decision` too: it says so, and has that reason in `acceptIssue`
  where it could be decided together with others.
- `decide.ts` carries out a person's choice of them, one after another, through
  `requestMerge` and `closePull`. It takes only the action the sorting offers at
  the head and base they saw, reads the protected files of that commit first, and
  never sends a confirmation (`acceptHold`, `acceptMissing`, `acceptNoChecks`,
  `anyway`): what needs one is decided alone. The only thing it takes is
  `acceptIssue`, sent back for that very pull request.

## Kaido's opinion on a pull request

- `recommend` (`lib/core/pulls/opinion.ts`) says merge, fix, close or step, for
  the list alone: fixed rules first, on what is stored, then the `PullOpinion`
  of this head commit and base. A step or a close by the model counts over
  failing checks. Drafts, and what a fix run still works on, get none.
- For a fix run's own pull request the summary is the `What:` line of its note,
  or `Cause:` in an older one.
- `opinion-tick.ts` (its own scheduler area, in the background) asks the
  reviewer's model where the list says `looking`: ten a minute at most, one at
  a time. A bot's rebase with the same added and removed lines (`diffKey`) takes
  the old one over. Three tries ten minutes apart, then it is `failed`, and what
  was said before is dropped (`dropOld`). Only an old step goes on holding.
  Those given up while the model counted as stopped get two more tries once it
  works, within the same ten a minute.
- Usage that is out (`ModelError.noRoom`) is no try: nobody is asked for 15 minutes,
  and the rows say `paused`. Those count as ready again, so that a model without
  credit does not hide them from the badge; `looking` ones do not count.
- The model gets the diff, the description and, for up to three dependencies
  that change, where the code uses them (`lib/core/pulls/uses.ts`). All of it is
  quoted, and only the tool's answer counts. It never merges or closes.
- GitHub's code search (`findText`) finds nothing in a repository it does not
  cover, so an empty answer proves nothing: then the files of the base branch
  are read (`searchFiles`), within limits. The model is told which it was:
  found, not there, or could not search. With the last, a close is not accepted
  and the summary starts with that it could not be checked. A rebase then checks
  again, and asks the model only where that gives something. Submodules are not
  read, so with one nothing is "not there".
- It holds merges by `holdReason` and nothing else, so every way to merge asks
  it. One on an older commit holds until there is a new one,
  or none could be made.
- "Fix first" does not hold: a press has to send the reason back, or `fixFirst`,
  which gives it to the fixer (`PullRun.toFix`). That run merges only once the
  fixer pushed something.

## Main branches

- `lib/core/main` reads what ran on the default branch of each GitHub
  repository, and on the branch fixes are merged into where that is another:
  the check suites and statuses of its newest 20 commits, plus the last known
  run of each workflow by its id. One GraphQL request each five minutes, two
  while something fails or runs, at the next minute after a merge or a finished
  check on such a branch was delivered,
  ten after a refusal. The screens read only `MainBranchCheck`.
- A workflow is what its newest run that passed or failed says, on whatever
  commit. Cancelled and skipped runs say nothing, and one under way leaves the
  state as it was. Runs set off by issues or pull requests do not count. A
  workflow that was deleted or turned off is dropped, and so is a check without
  a workflow once it is quiet for 14 days.
- The App has `checks: read` and `statuses: read`, not `actions: read`, which
  every install's owner would have to accept. So logs are not read, only the
  failed step and the errors noted on the check: of each its first lines, which
  name the test and what it expected (`describeGithubFailure`), and the exit code
  only where nothing else is noted. A session gets the same. Where the App is not told of
  checks, a pass is seen by the next read, within about three minutes. Where
  GitHub does not show the workflow of a run, each job stands for itself.
- A failure that lasts 10 minutes, with no newer run under way (at most an hour
  of waiting), becomes a real issue (`Issue.mainBranch`), so that deciding,
  counting and fixing it are what they are for any other. There is one for each
  repository, branch and workflow. A new failure adds a line; a pass closes it,
  after a session at work has finished, and stops a fix that waits in the queue
  or for a person; a failure within a week reopens it. One
  a person closed otherwise stays closed until the workflow passed.
- Kaido fixes it by itself (`handOver` in `main/issue.ts`), as an AI verdict:
  once each time it breaks, and never after a person decided on it since. Where
  the app has every fix approved, or somebody not trusted commented, a person is
  asked, and so it is for a second try.
- Who broke a branch often repairs it, and Kaido does not see a person's session
  before it pushes. So it starts 30 minutes after the first failure, and not
  while a newer run is under way, a fix for another failing main branch of the
  repository is at work or was just merged, or, for 2 hours, a pull request
  opened since is open there (no bot's, none from a fork). Until then there is
  no issue, or the closed one stays closed. What such a pull request is about is
  not guessed: later the session looks, waits for it (`KAIDO-WAIT`) or ends with
  `already_fixed`, which closes the issue. That it is no bug, a person confirms.
- An issue closed as fixed after the last failure proves nothing, nor does
  another workflow that passes. Until the workflow finishes a run, its check is
  `next_run`: off the overview and the count of failures, and shown as waiting on
  the page of main branches. This has no end of its own, as a workflow may run
  once a month. Kaido starts no run (it may not, see above). A failure that a
  person closed for another reason is off the overview as well.
- Each failure is shown as a card (`lib/core/cards/main.ts`): that of its issue
  while that is open, else one that says what it waits for. The overview leaves
  out those whose card is above.
- The AI issue reviewer judges it only when a person asks. Where several
  apps use the repository it is of the one linked first. It is not pushed to the forge, matched with reports or
  shown on the portal: its title names a repository.
- The fixer is told that the cause may be a permission, a secret or a setting
  elsewhere, and to say then what a person must do and where. It starts no
  workflow, release or deploy; it may run failed jobs again ("Checks that fail
  for a reason outside the code"). `.github/**` is always protected for it,
  so a person merges a change to a workflow, unless the model finds it fine
  ("Protected files").

## Branches

- `lib/core/branches/clean.ts` deletes the branch of a fix run that is over, and
  no other: not a person's, nor one of Renovate. Its pull request was merged and
  the branch is still at the commit that was merged, or it was closed and the
  base branch has every commit of it. A squash leaves the commits out of the
  base, so after a close only the commits count, not what they change.
- It stays while an open pull request comes from it or goes into it, while
  another run is at it or builds on it, and where it is protected, the default
  one, one of the fix setup or called like one that is released, deployed or
  worked from (`isLasting`). All of that is asked of the forge right before. What
  stands in the way is looked at again every six hours, for a month.
- It goes by the runs (`FixRun.branchSettled`) and not by the webhook, so it
  also does those that ended before there was this. GitHub's own setting for it
  is never changed: that one would also delete branches of people.
- `left.ts` lists branches named like those of Claude Code and Codex whose last
  commit is a day old and in no pull request, also where Kaido did not start the
  session. One that the base branch has whole is left out, as is one that a run
  is at. A branch on which a session worked on a pull request is not listed:
  Kaido added its commits to that one. They are read every six hours
  (`BranchRead`), and the screen reads only `LeftBranch`.
- A person opens a pull request for one, which the fixer and Kaido's opinion then
  treat like any other, or leaves it until the next push. There is no button to
  delete one: each has commits that are nowhere else.

## Outages

- `POST /api/v1/outages` takes Uptime Kuma's own webhook with an organization's
  `OutageKey`. `lib/core/outages/kuma.ts` reads it and drops query strings,
  sign-ins and secrets before anything is stored. It only writes down an
  `Outage`; the tick (`outages/raise.ts`) makes the issue after 3 minutes, so a
  restart in between leaves nothing. Times are Kaido's own.
- An issue is made of all that went down within 2 minutes of the first. By then
  all of those are known, so its title never has to grow. One monitor and
  several are kept apart: down alone later is another issue.
- `Issue.outage` is a real issue that the AI issue reviewer judges by the rules.
  Like a failing main branch it is not matched with reports, shown on the portal
  or pushed to the forge by itself. Its one report always says how things stand.
- It closes as `recovered`, a reason only Kaido uses, when all it names are up
  and no fix is under way or waits for an answer. That is decided at the moment
  of recovery only, so one a person reopens stays open.
- The app of an issue is chosen by a job where it is not known
  (`forge/route`), among all apps of the organization. The answer is kept on the
  monitor when the issue is about one. Only live apps are chosen from, and the
  monitors of an archived app make no issues.
- Monitor numbers are per Uptime Kuma, so monitors belong to a key. A new key
  takes over those of a revoked one by number and name.

## The fixer on pull requests

- `lib/core/pulls/care.ts` picks by facts: failing checks or conflicts, no
  draft, a branch of the same repository that is not the base, target or
  default branch and that nothing else merges into, no run or working fix run
  on it, and by the schedule none on hold. Merge refuses to fix such a branch too, and so does a run's start. The organization's rule (`pullRule`, empty for
  the default) goes into the task and can only narrow that. It runs when the
  scheduled review starts, or by hand. By itself it starts at most the organization's
  configured scheduled-run limit (default 10, range 1–1000) in a rolling 24 hours
  and 6 a pull request until a person presses "Run the
  fixer". Queued fix runs go before pull request runs.
- Conflicts alone are no question for a person. Where nothing else is wrong, the
  rule takes one up within minutes of a read of the list, not at the scheduled
  review (`lib/core/pulls/conflicts.ts`), and the card says that nobody has to
  act. `solves` in the list decides, with the same limits and exceptions as any
  other look of the rule. Conflicts solved before do not count as a failed try
  when the base branch moves on. One that a person opened waits until its head
  has stayed the same for an hour (`headSince`), unless the fixer pushed it: else
  a push of whoever is still at work there would be refused. Conflicts take at
  most half of the day's runs. Renovate and Dependabot have a day to rebase
  their own (`conflictsSince` in the snapshot). A person is asked once a session
  came back without having solved them, or they stopped it (`leftConflicts`), and
  then the question says why: the two sides contradict, or a protected file
  would change.
- A failing update of Renovate or Dependabot does not wait for the scheduled
  review either (`lib/core/pulls/updates.ts`): it starts once all checks of the
  commit are in, once a commit, within the same day's limit. It waits, as
  Waiting (`pull_request`), while an open pull request of somebody else writes
  the same versions (`bumps` in the snapshot, `carriedBy` in `update.ts`; lock
  files do not count, and drafts are not read). Another title is another version,
  which gives new tries; a rebase does not.
- The session on such an update first decides whether the version should be taken
  at all. `KAIDO-HOLD:` puts it on hold by itself, as that can be undone and ends
  by itself: `PullHold.why` and `title`, until the title is another one or its
  checks pass. It never does that against a person who asked for the merge.
  `KAIDO-IGNORE:` is asked of a person (`closeWhy`, kept through rebases while it
  fails), and their yes closes it: that is what tells both bots not to offer that
  version again. Where a close is not enough, as with a group without a version,
  the session files the rule for the bot's settings as an issue.
- Pull requests into one branch that change the same files are got ready one at
  a time (`lib/core/pulls/turns.ts`): each merge would bring the others into
  conflict again. Conflicts wait, as Waiting (`pull_request`), while another one
  is ready to merge or on its way there, or is older and has its own to be
  solved; a day at most. Failing, held and draft ones hold up nobody, and
  neither does one whose files are not known yet (`files` in the snapshot). A
  press of Merge does not wait for those. Several presses go in their order: one
  with nothing but conflicts stays in the queue while an earlier one with the
  same files moves.
- A merge that was asked for, or that a verdict decided, goes back to the fixer
  for conflicts alone (`goesBack`), whatever flag came with the press. So
  "Merge" is enough for a conflicting one without failing checks. Where a press
  did not say `fix` and that session also changed files that only one side or
  neither had changed, they go to `protectedFiles`, for one more press. A merge
  by a verdict starts no session once the rule is off. One that a
  version before dropped for them, or that fixing off ended, is taken up again
  for 7 days (`take-up.ts`), at the head that was pressed only.
- A protected file that the pull request changes just as before, by its patch,
  after the base branch was merged in is not a change to it.
- A `PullRun` is one go at one pull request. Its sessions share the
  repository's queue with fix runs. Rows are kept: the timeline says who asked,
  cancelled and merged.
- The session commits on its own `claude/` branch. Kaido checks what it changed
  (protected paths, always with `.github/**`, which only a press of Merge opens)
  and then fast-forwards the pull
  request's branch, never forcing. So a push by anybody else stops the run, and
  nothing unchecked reaches the branch. A session that pushed there itself is
  checked all the same.
- Green means the required checks and every check of the commit the fixer
  started from. One that never registers times out as not green.
- One whose job lost that name is not waited for (`pulls/renamed-checks.ts`).
  The workflows have to prove it: a job had exactly that name, and in the merge
  of head and base none can have it. The same job has to have run under its new
  name. The pull request's own change counts only with a press behind the merge.
  `requiredChecks` are never dropped: a person named them.
- With conflicts GitHub runs no `pull_request` workflows, so that commit does not
  say which checks to expect. Without `requiredChecks`, `readCheckHistory` does:
  the newest commit of the pull request on which such a workflow ran, else what
  ran on most of the last five merged into the same branch. No checks is fine
  only where those had none. Where nothing tells, it stops; where the forge does
  not answer, it waits.
- Two tries a pull request, until a person pushes to it or asks again. A bot's
  push does not count as that.
- A merge comes from a person's press (`requestMerge`, which sets `mergeBy`) or
  from a verdict (below). A press merges at the head they saw plus the fixer's commits, squash first, not past branch
  protection. It merges at once only where `requiredChecks` is set and all
  passed, or where they accepted that there are no checks and the pull request
  has not changed for the settle time; else it waits for the checks to settle. A
  push by another, another base, a draft or a close drops it. A merge settles
  fix runs through `pullRequestMerged`.
- One push by another does not drop a press: Renovate or Dependabot rebasing the
  update it opened (`lib/core/pulls/rebase.ts`). The bot made the push, every
  commit beyond the base is signed as its own or was added by the fixer in this
  run, and title, branch and base are the same, with no file more than on the
  commit the person saw. In `.github/**` and the repository's protected paths the
  changes themselves have to be the same, by their patches: else, or where the
  forge does not show one, the merge ends and takes a new press. The run goes on
  at the new head and waits for the
  checks that ran before (`startSha` stays). The title is compared until the
  merge, as a bot writes it after the push. Where the fixer's commits are gone,
  what they were tried for no longer counts.
- Once the fixer changed a workflow (`PullRun.protectedFiles`), that press no
  longer merges, unless the model finds the change fine ("Protected files"): the
  run goes on until it is green and then ends, for one more press. A press at
  that head while it goes on counts as that one.
- The button says what the press does. Where that changed before the press
  arrived, the server refuses. An assistant is told which flag to send instead,
  and without `fix` the fixer never starts for it.
- However green, one is held where a step outside the code comes first
  (`lib/core/pulls/hold.ts`). Kaido sees one kind in the diff: a database image
  of another major version, as checks start with an empty database
  (`database.ts`; CI and test files do not count). The fixer names any other
  with `KAIDO-FIRST:` (`PullRun.holdWhy`), which stays through later pushes.
  Kaido's opinion can name one too, or say that it has no use any more.
  `requestMerge`, `finishMerge` and a fix run that merges by itself each read
  the diff again. Only a person who sends the same reason back (`acceptHold`)
  gets past it, so a new reason holds again. The list keeps what a diff showed
  for each head commit in the snapshot, 30 diffs a read.
- A press stays wanted. `PullRun.failures` (`lib/core/pulls/failures.ts`) keeps
  what failed and what each session did; the next task quotes it. The run goes
  back to the fixer for failed checks, new conflicts, a refused merge or a lost
  session. Conflicts that were gone after a session (`solved`) are no failure when
  new ones come. When two tries in a row fail for the same reason, after six failures,
  or when the session says that only a person can put it right
  (`KAIDO-ABANDON: needs_person`), it waits in `checking` with the reason in
  `blockedOn` (`isStuck`). It is looked at every ten minutes and still merges
  once green; a press gives it new tries.
- `PullRun.stuck` says why as a code (`lib/core/pulls/block.ts`): `code` for
  checks, conflicts and sessions, which a press tries again; `permission`,
  `forge_rule` and `unknown` for what only a person can do. `blockOf` makes the
  card of those, with steps and links, the same for the list, the run and the
  answer to a press. `permission` comes after one try and never starts a fixer.
  It is also shown before the press, from `ciFiles` in the snapshot and
  `ForgeConnection.mayWorkflows` (`lib/core/forge/grant.ts`), which the
  scheduler, GitHub's `new_permissions_accepted` and "Check again" refresh. Once
  it is there, the run goes on without another press. GitHub's own words
  (`said`) are cut, scrubbed and untrusted.
- A merge that GitHub keeps refusing is tried once an hour, without a new entry.
  Where the session says to leave it alone (`KAIDO-LEFT:`), the merge ends.
- What Renovate says about its own commits (`saidByBot`) is not expected on
  another one. What it still waited for there (`checksBefore().held`) is worked
  out by `lib/core/pulls/age.ts` where it is the update's age: a day, or longer
  where the repository's own Renovate settings say so or a preset they extend
  (`presets.ts`; one that cannot be read leaves it to a person), from the newest
  release that `pnpm-lock.yaml` names in the final change (npm is asked only for
  public repositories). Where it does not name them all, the bot's count from
  its last commit, and what was added to them from when it was pushed
  (`changedAt`). The merge
  waits in `checking` until then (`restsUntil`), its conflicts too, and a press
  with `acceptMissing` skips the wait on that commit. Where no time can be told,
  or it is about something else, the
  run ends, with the names in `missingChecks` for the next press to accept. Statuses
  of other apps stay expected: a CI outside GitHub Actions reports by status
  too, and nothing tells the two apart. `PullRun.awaits` is what the last look
  missed, for the card.
- A session ends with `KAIDO-CLOSE:` and a sentence (`PullRun.closeWhy`) where a
  pull request has no use any more. That drops a merge that was asked for and
  offers a person to close it (`lib/core/pulls/close.ts`). With
  `KAIDO-CLOSE-SURE:` Kaido closes it by itself, by the same `closePull`, and
  posts the sentence in a code block. `leftToPerson` says when it does not: a
  fork, an author who may not write to the repository, another head or base, a
  press of Merge after such a sentence (`PullRun.keep`), opened again after any
  close, or any of this not readable. `droppedByRenovate` says the same without a
  session, by author and title together; the rule leaves those alone.
- One run at a time has a branch. A press while a fix run has it (`fixClaim`)
  waits (`heldById`), and takes over the commits that run checked, where
  `onlyOurs` finds each one signed by a session of Kaido's or by its App: the
  branch is open to the team. Where they change `.github/**`, it ends green for
  one more press. It ends where the fix run leaves it to a person. A fix run that merges by itself takes no
  press.
- With `Organization.pullJudge` (off by default) a session also judges those that
  need no fix, by the rule and what the repository's apps add (`App.pullRule`).
  Its last message starts with a verdict from a closed list and a sentence
  (`lib/core/pulls/judge.ts`); only the verdict has an effect. `whyPerson` in
  `run.ts` decides what is a person's whatever the verdict: forks, missing
  reviews, `needs-human`, protected files anywhere in the pull request, and what
  a fix run opened, whose strategy says who merges. It is asked before the
  session and again right before the merge or close. Failing checks stop both, no
  checks stop the merge. A close also asks `leftToPerson`. A held
  one (`hold.ts`) is not merged by a verdict. A verdict has no press
  behind it, so failing checks end the merge: only conflicts alone go back to the
  fixer.
- A person's press counts over the verdict. One to close then only offers it, as
  `KAIDO-CLOSE:` does.
- A green update of Renovate or Dependabot is judged within minutes of its checks
  passing, not at the scheduled look (`updates.ts`), once Kaido's opinion is
  there, as that can name a step. Until then nobody is asked for the merge. The
  list only says so where `care.ts` would really start it (`toBeJudged`); else it
  would wait for nothing. These take at most half of the day's runs, as bots
  rebase the others after each merge; with none left they wait
  (`day_limit`), and the scheduled look may use the rest.
- A head is judged once, until it changes or a person presses "Run the fixer". A
  person who stops the run or takes the merge back settles that head too.
- Where the rule only wants it to get older, the verdict is `wait` with a moment
  (`lib/core/pulls/wait.ts`). It is stored as `person` with `waitsUntil`, so the
  release before asks a person. Until then it is Waiting (`rule_time`) and no
  session looks at it, also after a bot's rebase of the same update. At that
  moment it is judged anew, whoever opened it, and only that verdict merges: the
  moment is a session's word. Another commit of a person, failing checks,
  conflicts or another rule (`ruleKey`) end the wait before. Such runs count as
  no try. One further away than 31 days, or a third at the same commit, is for a
  person, and so is one that nobody would judge again.
- No session starts to judge a green one where its end is known
  (`lib/core/pulls/spare.ts`). A step outside the code comes first, which no
  verdict gets past. Or the last session left it to a person, and since then it
  was only rebased: same title and base, the same patches in every file, the
  same rule, and no word of a person about it. The run then ends with what that
  session said. What cannot be compared is judged.
- The default branch is the truth, however work got there
  (`lib/core/pulls/in-main.ts`). The forge settles only pull requests into the
  branch that was pushed to. So each read of the open ones, which a push to the
  default branch brings on, also looks whether the head of one into another
  branch is in it. That branch may still need it, so the card only says so
  (`inMain` in the snapshot) and a person closes it. Kaido closes by itself only
  what its fixer opened, no draft, into a branch of the fix setup that has
  nothing main lacks, whose very head was seen missing from main before
  (`missingFrom`; not one reset to main) and whose change main's files still
  have (not after a revert). Never one that others go into or that somebody
  opened again. Its runs end as `merged` only after the close; one that a pass
  took for turned down in between too. Opened again, its fix run goes back to
  where it was (`was` in the timeline) and its issue is no longer fixed. The same
  read keeps which branches of the fix setup are
  all in the default branch while that has changes they lack (`overtaken`).
- A pass also reads the pull request of a session still at work (`watchPull`),
  after it read the session, so that words that end it are kept. Merged or closed
  by somebody else, the session is stopped and the run ends: as `merged` where a
  merge was asked for, else `cancelled` or `stopped`. The webhook only wakes the
  repository's pass, so it never cuts into a close by Kaido. An answer the forge
  does not give changes nothing.
- What Kaido writes on a pull request it closes is fixed text: the session's
  sentence is only shown in Kaido.

## Comments, severity and abandoning

- A comment on an issue is an `ActivityEntry` of type `fixer_comment`; notes
  sent with a fix are one, saved before the run is queued. The AI issue
  reviewer reads them with the team's notes. Every
  run's task has all of them in their own section, above the quoted text. A
  running session is also sent new ones, and one that waits goes on with them
  (see below). A `FixerDelivery` row is made before
  each handover, so no session gets one twice; a failed send is not repeated.
  A provider may take no message while a turn runs (Codex cloud): that refusal
  is `CONFLICT`, no failure. The comment goes in when the turn ends, before the
  work is judged (`sendMissed` in `lib/core/fix/machine.ts`).
- `Issue.kind` and `severity` are what holds (`lib/core/issues/triage.ts`): a
  person's choice until cleared, else the latest review's (`reviewed*`). Only a
  bug has a severity. A rating the reviewer got wrong is left empty.
- A session abandons a fix by starting its last message with
  `KAIDO-ABANDON: <reason>` (`lib/core/fix/abandon.ts`). Kaido reads that
  message from `session_status`; the session summary is a line written about the
  turn and is not used. A pushed branch with changes counts over it, except over
  `needs_person`. Only the
  reason has an effect (`lib/core/review/hooks.ts`); the explanation is shown to
  the team.
- A session can be done and still be reported as working. Where its newest
  message is one of these ends and nothing followed for 10 minutes, its turn
  counts as ended (`lib/core/fix/quiet.ts`), also for a pull request run. Not
  with words from before a comment it was sent, or before the usage limit.
- A branch that somebody merged by hand before Kaido had a pull request for it
  is gone or has no changes left. The run then ends as merged, where that went
  into its base or target branch.
- Kaido closes only over what the session had: a comment that did not reach it
  goes to a person, and a report that came in after it started sends the issue
  back to the reviewer.

## When the model cannot be asked

- Every call to the install's model goes through `reviewRunner`
  (`lib/core/review/llm.ts`). It throws a `ModelError` alone
  (`lib/core/model/failure.ts`): budget, key, rate, outage or refused. Its
  message is safe to log and its `sentence` is for people.
- There is one model, so one row (`ModelState`, `lib/core/model/state.ts`). It
  counts as stopped at once without budget or with a wrong key, else after three
  failures in a row for one reason. Then Issues shows a line and each admin gets
  one mail: none for the same reason within a day, and while it lasts at most
  one a day, also where the reason changes. Any call that works clears it.
- While stopped, one small call an hour looks again (`model/look.ts`, its own
  scheduler area). Without budget nothing else is sent, but for what a person
  presses. Cards then come in Kaido's own words, and an issue's app is asked of
  a person, as for any failure.
- A run that the model ended is `ReviewRun.cutOff`: the reviewer's tick goes on
  with it once the model works, at the latest 15 minutes later.
- `ModelUsage` counts calls and tokens by month and purpose, for the install. A
  refused call used nothing.

## Out of usage

- Each session provider is one `FixerConnection` row with a pause of its own
  (`lib/core/fix/usage.ts`). The row `install` is the one from the environment;
  a person's pause is kept there and holds for all. The queue as a whole is
  paused (`pauseView`) only once none of them has usage left.
- One connected in the settings may be in a network of one's own, but not at a
  link-local address (`lib/core/fix/reach.ts`).
- An agent can ask to connect one (`connect_fixer_provider`,
  `lib/core/fix/proposals.ts`, `FixerProposal`): an address and nothing else, so
  no token passes through a model. Kaido could not tell a token that a client
  filled in from one that a model wrote, so the tool takes neither. The answer
  links to a page of its own (`paths.connectProvider`), where an admin gives the
  token and says yes in one step, also when they have to sign in first. It is a table of
  its own, so that nothing that picks or asks a provider ever sees it, and Kaido
  sends nothing there: an agent must not make it look around its network. An
  admin's `connectFixer` with that address ends it, or keeps why it failed.
- `fixPass` asks before a run's next step starts a session or sends one on: a
  session that is there goes on where it is (`mayGoOn`), and a new one gets a
  provider from `chooseFixer` (`lib/core/fix/choose.ts`). A run that waits for
  its own provider lets the others go first. Steps without a session (checks,
  merges, pull requests) go on.
- `FixRun.fixerId` and `PullRun.fixerId` say where the session is: everything
  about it goes through `fixerOf(db, run)`. Null is the one from the
  environment. `failedFixers` are those that did not start the session: they
  come last, and while another is left it is no try of the run. Once the tries
  are used up and another one that may have it is only out of usage, the run is
  `queued` and waits for that one (`givenUpOn` in `ran-on.ts`).
- A session that ends with no push, no question and no reason is an `ended` fact
  in the run's timeline (`lib/core/fix/elsewhere.ts`). After two in a row at one
  provider, that one gets no more of the run and the next one that may have it
  and has usage left does. Only without one does a person get the run, with who
  ended how many and the last words. A push, a question or another try starts
  the count anew.
- A provider that cannot tell whether its session pushed says so (`pending_note`
  without a `branch`; `unsure` in the poll). That is not "no push": a new
  session would do finished work again. For Codex cloud the forge is asked for
  `codex/<session id>`, and what it has or does not have counts. Where it does
  not answer, or no branch is known to look for, the run looks again later, and
  after its session's time a person gets it.
- A provider can lose sight of a turn: the poll is then `unknown`, neither at
  work nor over (`lib/core/fix/lost-turn.ts`). It counts as at work for ten
  minutes, in case it is found again. Then last words that are an end Kaido knows
  still count as the result. Without them the session is cut short: stopped and
  archived, and a new one is told which branch it had pushed. That branch is not
  delivered, as it can hold half a fix. A session that ran past its time is cut
  short too, if another provider can take the run; else a person gets it. After
  a cut (`ended.cut`) that provider goes last at once, not after two. A run with
  a pull request of its own keeps its session, and what is pushed is checked. A
  run on somebody's pull request (`PullRun`) does the same with its one other
  try. Triage has its own, short time for a session and needs no more.
- Try again (`again` in the timeline) puts those that failed last, and starts a
  new session elsewhere where the old one only ended with nothing or ran too
  long. A person or an agent can name the provider (`mayTake`); the run waits
  for it where it is out of usage. An open pull request stays with its session.
- A run that has begun and that no provider can take, while others can take
  other runs, asks a person after an hour (`noneTakes` in `machine.ts`).
- A session that a run leaves, or that ran past its time while its provider did
  not answer, is stopped and archived (`lib/core/fix/left-session.ts`). Until
  that worked it is a `LeftSession` row, tried every ten minutes for a week,
  unless a run goes on in it.
- Known from the fixer's `usage()` (`plan_usage`), from the words Claude Code
  leaves where it stopped, from the session's record, and from a refusal
  (`lib/core/fix/limit.ts`). A session could write those words itself: all it
  would get is a pause.
- From `STOP_STARTING_AT` percent of a limit that all sessions share, none
  starts; those at work go on. In an admin's own order it is each provider's
  `maxPercent` instead (`stopAt`), which also holds where the plan would go on
  for extra money, unless it is 100. A change of it looks again at those that
  are stopped (`lookAgain`).
- A run whose session stopped on the limit is `queued` with `limitedAt` and its
  session id: no time limit counts, no try is used up and nobody is asked. It
  goes on by the same way as one that waited for an answer, before the rest of
  the queue. A refused start leaves the run where it was.
- The record is the account's, so it alone does not say that a session was
  stopped. Where a turn ended without words for the limit and its work is
  pushed, that work goes on: a pull request and its checks need no usage. Not
  for a test writing session, which has to say how it went.
- The pause ends when `usage()` says there is room. Where the fixer cannot tell,
  one session goes first, two minutes after the reset or every 30 minutes, and
  the others follow once it is seen to work. Then one starts per minute until
  the queue is empty.
- A person can pause the queue too (`set_fixer_pause`); that only stops what
  has not started, and only a person ends it.

## Checks that wait for a machine

- Each check may run for `Repo.checkMinutes` (60 by default), from its own start
  (`checkTime` in `lib/core/fix/free-machine.ts`). Where the forge gives none, or
  a required one does not show, that starts anew with each check that starts or
  finishes. A fix has 3 days for all of it, so that pushes cannot stretch it.
  `suggest_check_limit` proposes a limit from past checks; it reads the forge, so
  no page does it unasked.
- While all that is left is queued (`ForgeCheckRun.queued`, only from GitHub's
  check runs), no time counts, and Kaido goes on waiting, for 3 days in all.
  A required or expected check that does not show can need one of the others, so
  while it is missing every check of the commit counts for this, on the list or
  not. Once none is queued or running, a check that is still missing has the
  usual limit, and then it stops the merge.
- A fix run says so in `ciState`, a pull request run in `awaits`. The fix run
  stays `waiting_ci` but holds no place, is looked at every 3 minutes, and goes
  on with a comment. Only as many as the repository has places wait like this:
  each one more holds a place, so that the queue does not grow without end
  (`lib/core/fix/places.ts`). After 3 days a person gets it; a merge that was asked for
  stays asked.
- A run a person got only for that time (`ciState` "timed out") goes on by
  itself once the checks of the same commit are in (`lateChecks`): it is
  delivered again, with every look on the way. Not when its branch moved, a
  step comes first, or a later run or a pull request run is at it.
- A merge that was asked for stays asked too: the pull request run waits in
  `checking` with `stuck` code `late`, and goes on at the same commit
  (`goOnLate` in `lib/core/pulls/run.ts`). While fixing is off neither starts
  anything; both go on once it is on again. One whose expected checks never
  showed ends, and the next press names them.
- Merges that a version before stopped for that time are taken up by
  `pulls/take-up.ts`, never by a migration: only a person's press of the last 7
  days, whose issue is open or fixed by that pull request, and nothing held or
  closed since. Each stays `stopped` until its checks are in and it is its turn,
  so that the version before never finds many at once.
- Their checks can be days old, so without batches one goes on at a time for
  each branch, of both kinds together (`lib/core/fix/late.ts`; one whose session
  has waited an hour for a person lets the next go), and it merges only at a
  commit that has all of that branch: else Kaido merges the branch in and waits
  for the checks again, three times at most. If the pull request's own change to
  a protected file is not the same after that, or cannot be compared, the merge
  waits for another press (`changedOtherwise`). Where the branch brings a
  workflow change and the App lacks the permission, the first one keeps its turn
  and waits for that (`ciState` "waiting for a permission", `stuck.update`), so
  that a person is asked once for each branch. A fix run's pull request into
  another base branch is closed then, as it would bring the target branch along.
  Those that wait for their turn say so (`ciState` "waiting for its turn",
  `awaits.turn`) and need nobody.
- A late fix run does not wait for a free place, as a busy repository never has
  one. A session it has to go back to does.

## Checks that were cancelled

- A cancelled check says nothing about the change, so it is not a failed one:
  `getChecks` gives it as `pending` with `stopped`. GitHub also says "cancelled"
  of a job that ran into its own time limit. Only the note on the job tells that
  apart (`forge/github/stopped.ts`), and that one stays failed. The list does not
  read the notes, so its `cancelled` can be either. Another check of the same name
  on that commit takes its place, unless that one was skipped.
- Once nothing else runs, Kaido starts them again by a commit without changes
  (`pushEmpty`), as the App may not run a job again. A fix run does so on its own
  branch, a pull request run after a press of Merge or where the rule took it up
  (`care.ts`). No session starts for it. Twice at most (`lib/core/fix/restart.ts`),
  never on a fork or on a branch that others go into, and not with fixing off:
  then a person is told, and it goes on by itself once they pass.
- Without batching, pull request runs do so on three pull requests of a
  repository at a time (`RESTARTS_AT_ONCE`). The others wait and need nobody.
- The same commit starts checks that never ran on a bot's release
  (`pulls/release.ts`): its workflow opened it with its own token, and GitHub
  holds the checks of those until a person approves them. The rule does so within
  minutes, once a head, only where the whole diff is a release and checks do run
  on other pull requests of that branch. Then the same run judges it, where Kaido
  may merge. None is merged by a verdict without checks.
- That commit changes nothing, so what a person accepted at the press still holds
  on it, and "fix, then merge" is still to be fixed (`isAsItBegan`).
- A session that waits for checks (`KAIDO-WAIT: checks`) runs them again itself.
- With batching the slow checks of a pull request are its batch's to run,
  whatever became of them on its own commit: `ownListed` leaves them out of the
  list and the rule too, as `ownChecks` does for a merge.
- Kaido cancels no run at a forge. The lines it shows for a workflow let a newer
  batch end the older one's run on the same batch branch, and nothing else.

## Merges that are tested together

- With `Repo.batching`, the checks named in `slowChecks` run on a batch and not
  on each pull request (`lib/core/batches`). Off by default.
- A run that would merge now joins the line instead (`joinLine`, a
  `MergeEntry`): a pull request run in `check`, a fix run in `watchChecks`. It
  does so again at each look, so `okAt` says that every rule before a merge
  held a moment ago. A fix run in line (`ciState` "in a batch") holds no place.
- `batches/run.ts` works the line once a minute, one batch for each base branch
  at a time, and never waits for a batch to fill. It merges the members into
  the newest base branch on `kaido-build/<base>`, which sets nothing off, and
  then puts the result on `kaido-batch/<base>` in one push.
- Green: each member's run looks once more, and the base branch moves forward,
  never by force, to the very commit that was tested. GitHub then shows the pull
  requests as merged, with merge commits also where the repository squashes. A
  branch rule that forbids that push stops the batch with that reason.
- The base branch or a member changed: built and tested again. Once the base
  branch moved three times, a test is finished before the batch is built anew,
  and after three more in vain a person decides.
- Red: halves, one after another. One alone is tested a second time, and the
  base branch by itself where its commit does not say how it stands. What fails
  there too is nobody's: they wait until it moves, or 6 hours. Else the failed
  checks are left on the entry (`verdict`), and the run acts on them as if they
  had failed on its own commit.
- The batch's timeline keeps what each test said (`batches/history.ts`). The
  fixer gets every check that failed with its change while the batch was split,
  with its links and in how many runs it failed with and without the change. One
  that failed twice, once alone, and without the change passed at least once and
  never failed repeats: it comes first, it alone is compared with the next
  failure (`failureKey`), and one test that passes does not land the change. The
  base commit's own checks count as a run without it. Where only one run without
  it passed, and the change's last test did not fail the same way, the base
  branch is tested by itself before the change is blamed. Tests on an older base
  branch count for this only where the batch's own parts moved it.
- All batches that the same commit was in count, whoever asked for another. One
  that repeated in a batch before lands after two tests that pass, alone or with
  others, and goes back when it fails in the new batch too.
- A session that ends with `KAIDO-WAIT: checks` uses the verdict up
  (`forgetVerdict`), and the change is tested in a batch anew. A fix run that
  stops for a failure in a batch has `ciState` "failed in its batch", and Kaido
  does not recommend its merge.
- Alone in a batch: protected and workflow files, and database migrations. Never
  in one batch: two that change the same file.
- The required checks have to show on the batch's commit too, also in the
  trial. One that was skipped there counts only where it did not run on a
  member's own commit either (`leftOut`).
- A slow check that was skipped or did not start is not passed (`judgeBatch`),
  also with batching off while `slowChecks` names it (`ownChecks`): the workflow
  may still skip it. GitHub names a skipped matrix job without its values or with
  the expression as written, and `slowOf` finds the slow checks it stands for.
  Turning it on takes a trial (`try_batching`) that saw them
  run on such a branch, on an empty commit of its own. Kaido shows the lines for
  the workflow and does not change it.
- Its wait for checks follows the rules above: the limit for each that runs,
  and 3 days in the queue. A missing check is given up 10 minutes after the last
  other job of that commit was queued or within its limit. GitHub cancels a job after a day there, and others can
  cancel one at any time (`isCut`): the same batch is built and queued again,
  three times in all.

## Checks that fail for a reason outside the code

- No free machine, a network fault, a service that was down: such a failure
  passes by itself, so nobody is asked. The session runs the failed jobs of that
  one run again with `gh` (the App may not) and ends with `KAIDO-WAIT: checks`
  and a sentence on what it waits for (`lib/core/fix/outside.ts`). Only the
  first line has an effect, and a pushed change counts over it. The task says that only
  jobs that check or test may run again, none that releases, publishes or
  deploys. It may do so for
  a failing main branch and for the fix's own pull request, on GitHub, also with
  one fix at once. Where a session goes on, the rules are sent with it, as its
  task can be from before them.
- The exception: a job that releases, publishes or deploys runs again after a person said
  yes to that one run: the session asks for it with a button, and starts it
  itself. It never asks whether somebody did.
- A main branch whose every failed job failed in GitHub's own "Set up job", with
  nothing of the workflow run and only errors that are known to pass, is no fault
  of the code (`forge/github/setup-failure.ts`, kept as `latest.setup`). Its
  session is told to run that again and change nothing, and it starts after 10
  minutes, not 30, as nobody repairs that with a commit. It tries three times
  (`SETUP_TRIES_MAX`), then a person is asked. Where the new try was cancelled
  (`latest.cancelled`), a person is asked at once: who cancelled it had a reason.
- The run is `waiting_outside`: under way, but it holds no place and the issue
  stays with the fixer. Kaido watches the checks. A main branch that passes
  closes the issue, and the run ends as `passed`; a pull request goes on as it
  was, to a merge or to a person.
- The same failure (`failureKey`) goes back to the session 10 minutes after the
  last try began, then 1 hour, then every 6 hours. Another one goes back at
  once, three times; after that it waits its turn too. After 3 days, counted
  over all tries, a person gets a question that Kaido wrote. A new commit starts
  the count again, and so does the answer.
- `afterLook` decides that for fix runs and pull request runs alike; only how
  each reads its checks differs. A pull request run waits in `checking` with
  `outsideAt` set, keeps its session and holds no place. No try has failed, so
  `failures` does not count it. Once green it merges if somebody pressed Merge,
  else it ends as `passed`. After 3 days it needs a person (`isStuck`), or ends
  where nobody pressed. A fix run that takes the branch takes over the wait.
- What a fix's own pull request failed on is in its timeline
  (`lib/core/fix/returns.ts`). Another failure after a wait is added there and
  counts like any other that goes back.

## Several fixes at once

- `Repo.parallelFixes` (1 to 5, 3 for a new repository) is how many places a
  repository has. Fix, pull request and triage sessions share them. `fixPass` works all
  that hold a place side by side, then fills the free ones one by one: half done
  for the usage limit, then waited, then new fix runs and issues that a session
  triages, the oldest first, then pull request runs.
  With 1 the task says nothing of other work and a wait is not read. Never two
  at once on one issue or one pull request.
- Overlap is repaired afterwards, not predicted. A task lists the other work
  (`lib/core/fix/inflight.ts`): at most 3,000 characters, the first to go when
  the task is full, its file names before the rest. A branch is named only when
  the forge has it, with the files it changes (not for a confidential issue).
  Public words in it are quoted, and a trusted run gets numbers, states,
  branches and file names only, and nothing of a fork. It stands after the
  issue's own reports, whose heading names the issue: right before them, they
  were read as reports about the last issue in the list.
- A session that depends on another fix ends with `KAIDO-WAIT: <issue> merged`
  or `pull_request` (`lib/core/fix/wait.ts`). Only the number and the word have
  an effect, and a pushed change counts over them. It is not offered to a test
  writing session, or where the other fix lands in another branch than this
  run's base.
- `FixRun.waitingForId` says that a run waits, whatever its state: it holds no
  place, and no person is asked. It is not `paused`, which is a question on the
  issue: `queued` is a session to send on, `branch_pushed` a finished change.
- `endWaits` ends a wait when the other run merged, has a pull request where
  that was enough, ended, or waits itself, and after 3 days. Nobody waits for a
  run that waits and one job works a repository, so no circle forms. A run
  waits at most twice, and once for each issue. What the session is told is
  worked out again when it goes on (`afterWait`), with the commit of the merge
  where the forge says it.
- A run whose pull request went to a person is over, but nothing is merged. Who
  waits for its merge waits on for that pull request (`waitForHanded` in
  `lib/core/fix/pull-wait.ts`), for 3 days from then, by the rules under
  [Sessions that wait and go on](#sessions-that-wait-and-go-on).
- Work built on an open pull request (`buildsOnSha`) holds that one's commits.
  They stay set, whatever it waits for later, until the first is settled, and
  it builds on one at a time. Its own opens after the first has merged. Before
  that the forge merges in the first one's last commit, so that nothing it
  dropped comes back, and then the base branch, so that only its own change is
  checked. Where the last commit cannot be merged in, or no longer has the one
  built on in its history, a person gets it. When it clashes with the base it
  opens all the same, for a person where Kaido would merge it. If the first is
  closed, a new session starts from the base. A trusted run waits only for a
  merge.

## Sessions that wait and go on

- `needs_person` pauses the run (`paused`): its session is kept, not archived,
  and it holds no repository. `abandonReason` says for what it waits.
  `resumeRun` (`lib/core/fix/queue.ts`) lets a waiting run go on: `queued` with a
  session id means "send this session on", in the repository's queue. The
  session then gets, in one message, every comment it has not had.
- The other two reasons close an issue themselves, so they are narrow. What a
  person decides or answers is asked with a form, see "What a person is asked".
- An answer is the session's words until a person presses it: the button sends
  exactly what is on it, as a team comment.
- Closing the issue ends its run and archives the session, also one at work. A
  pull request that is open is left to a person. `stop_fix_run` does the same
  and leaves the issue open, with the question whether to try again.
- An answer is a team comment. Where it allows what the task ruled out, a
  protected file say, the message tells the session so. Kaido's own checks stay:
  such a change ends as a pull request for a person.
- A person answers with a comment, or by saying fix on the repository that
  asked, with or without words. Any other decision, and closing by whatever way,
  ends the run and archives the session (`endPaused`; the tick finds what no
  decision did).
- A comment that answers while fixing is off for the repository is kept on the
  paused run (`answerHeld`), which counts as answered. The issue is Waiting and
  says for what. A person may still decide otherwise, which ends the run and the
  answer. The tick sends the same run on once fixing is on (`resumeHeld`),
  landing no riskier than the repository's rules then allow.
- Whether a question still waits is derived from its issue and the runs after it
  (`questionOf`, `lib/core/fix/question.ts`), never read from the run alone. A
  run from before sessions were kept is `abandoned`, with its session archived.
  Its answer goes there too (`waitingRun`), unless another run came after it.
- An archived session is asked back first (`unarchive`). The owner's account may
  refuse that.
- Only words newer than `FixRun.heardAt`, by the session's own clock, are its
  answer. A session that is gone, refuses, waited over 30 days or says nothing
  for ten minutes is given up. If it may have got the message, it is stopped and
  archived first, so that no two are at work. A new one then starts in the same run, with the
  question, the comments and the name of the branch it had pushed.
- A stop may not end the turn: `acknowledged` is false, and the poll still says
  working. The run then says so (`LEFT`). A session that no run is on any more is
  kept as a `LeftSession` with its issue and pull request, and no other starts on
  those until its turn ended, or 6 hours passed (`leftAtWork` in
  `lib/core/fix/left-session.ts`, asked by `runner.ts`). Where the run keeps the
  session, it waits for the end of that turn and then goes on in it. A provider
  that does not answer, or has lost sight of the turn, holds up nobody: Kaido
  only tries the stop again.
- A run at `pr_open` keeps its session until its pull request is merged or
  closed. A comment sends it on. A turn without a new commit (`headSha`) changes
  nothing; with one, the branch is checked as the first time. It never opens a
  second pull request or starts a second session.
- So does one at `pr_for_human`, although that run is over: a comment takes it up
  again, unless a later run in the repository took its place. Handed over for its
  checks or a conflict (`ciState`), it is still merged once those are solved.
  For any other reason it is from then on a pull request for a person
  (`strategy` becomes `pr`), also when somebody else pushed to it. The tick sees when it is merged or closed.
- Where Kaido merges, failed checks and conflicts go back to the session first,
  with what failed before and what it did about that, quoted. The timeline keeps
  this (`lib/core/fix/returns.ts`). A person gets it when the last two failures
  are the same (`failureKey`: check, step and error), after `FAILURES_MAX` in
  all, or at once when the session pushed nothing, is gone, or the trust the run
  rests on went. What a person says starts the count again. Checks on a
  `pr_open` run are not watched here: "The fixer on pull requests" does that.
- Kaido merges only commits it knows, as the branch is open to the team.
  `FixRun.headSha` is the last one that was its own. What came after it is
  looked at when a turn ends, before the checks, and before a comment goes to
  the session (`known`, by `onlyOurs`). At the end of a turn a signed commit of
  the sessions' account that names no session is taken for this session's; at
  any other time it has to name one of Kaido's. Anything else leaves the merge
  to a person, and never becomes `headSha`.
- For a conflict the session merges the target branch into its own. From then on
  protected files are looked for against that branch, and the work only goes
  there.
- Kaido never merges for a closed issue: a person gets the pull request.
- A person's answer may send a trusted run on whose trust has gone since. It is
  checked before the merge as always, and then becomes a pull request for a
  person. A new session checks it before it starts.
- A run that only reproduces does not pause: it changes nothing on the issue.

## What stood in a fixer's way

- Except for a question ("How a session asks"), a session's only way to Kaido is
  its last message. Blocks at the very end of
  it (`KAIDO-ISSUE: app|kaido`, a title and a few lines) tell of a problem
  outside its task. `lib/core/fix/findings.ts` takes them off before anything
  else reads the message, and keeps each once a run in `FixerFinding`, three at
  most. So they are filed when a turn ends, not while the session works.
- Filed is reported: channel `fixer`, reporter `kaido:fixer`, which no other
  channel may use, and trust `anonymous`. The reviewer looks first, and its
  "fix" for such an issue waits for a person (`review/execute.ts`), but for two
  cases. What the work of trusted people needs carries their approval (next
  point). And with `Organization.fixFindings` (off by default) it starts like
  any other, where the work it was filed in goes back only to admins, trusted
  requesters or reports an app sent with its key (`fix/origin.ts`). That
  follows every finding to the issue its run worked on, whoever approved a fix
  on the way. An anonymous or keyless report, one from the portal or the forge
  that is not trusted, an app that asks before every fix, or a run whose start
  is not known (a pull request that is not Kaido's, or that others can comment
  on) leaves it to a person. Every other reason to wait still holds, and the
  report is trusted no more than before. All this is looked at again when the fix
  starts, as it may have waited in line.
- An issue keeps the approval of the work it was filed in (`carriedTrust`,
  `fix/origin.ts`), worked out each time from what it goes back to and never
  stored: the report stays `anonymous`. It needs all of this. The work needs it:
  a change elsewhere or `Wait: yes`, or an admin read what stayed on the run and
  filed it (`Report.adminId`). What is only met on the way is a wider scope,
  which `fixFindings` speaks for. Every report it goes back to is an admin's or a
  trusted requester's, whatever `askUntrusted` says, and they are trusted for the
  app it is in too: who is listed for one app starts nothing in another. A
  stranger's report or comment on any issue of that chain ends it. An
  approval of a stranger's report is for that fix alone and carries nothing.
  Triage is told and judges it as a part of that request, also a feature, and
  says human review where it asks for more: the session alone says that it
  needs something. The issue names who it was and links to where it came from.
- The same title for the same app joins the issue while that is unsolved. After
  that it is a new issue, never a reply to a closed one.
- What about Kaido goes to `InstallSettings.kaidoProblemsApp`, which an admin
  chooses. `held` says why one stays on its run instead, for a person to file:
  no app chosen, or a run that itself works on
  something a fixer filed (`chain`). `chain` does not hold
  what the fix needs, a change elsewhere or anything with `Wait: yes`, where the
  work goes back only to somebody trusted, as above (`endsChain`). So the parts
  of one request go on without a person, and what is only met on the way, which
  could go on without end, does not.
- A private source holds up only the fix. Where the session could read a
  repository not known to be public, and the app has a portal or a repository
  not known to be private, the issue is filed as confidential (`mayTell`,
  `findings.ts`), so nobody outside the team sees it. A person reads it before a
  fix in a repository not known to be private (`privateHere`), whatever the
  settings, as what that pushes can be read there. Its task has the rules for
  confidential issues and for private words. One that a person files is not
  confidential for that: they checked it.
- The session checks the words of a change it asks for itself. With `Unsure: yes`
  it is not sure that others may read them: where others could, the change stays
  on the run as `private`, and a person reads it first. The version before kept
  all from a private source so.
- `KAIDO-ISSUE: owner/name` is one that belongs in another repository and that
  the run's own work does without (`FixerFinding.aside`), like code to share or
  the same bug there. It goes to the app of that repository, as a change asked
  for does ([below](#a-change-in-another-repository)). `fixFindings` speaks for
  it as for a finding in the run's own repository, `Repo.companions` does not. A
  person is still asked where the fix is not for that repository alone, or
  another app that uses it always asks (`foundThere`). Its session is not told
  that another fix needs it. With `Wait: yes` it is such a
  change, whatever the mark.
- One that went to the wrong app does not move. A person has it filed anew for
  the right one (`refile_fixer_issue`, `lib/core/fix/refile.ts`), with a text
  they checked: the old reports, watchers and names stay behind. The new issue is
  a fixer's as well, so it is reviewed and its fix waits as above, and it is
  confidential where the old one is. The finding and the run that waits for it
  follow. The old issue closes as a duplicate, the one kind across apps, so
  whatever else waits for it follows too; with others' reports or watchers on it
  it stays open.
- With `Wait: yes` and `needs_person`, no question needed, the run waits for the issue
  (`waitingForIssueId`): a fix run as `queued` with its session, without a place
  (`issue-wait.ts`); a pull request run where it stopped (`endPullWaits`). At
  most two waits, one for each issue. Solved is closed as fixed. In Kaido's own
  app a merged fix must also run, so that waits for the next start of the
  process: Kaido does not know which commit it is. Closed otherwise, or after 14
  days, a person gets the question.
- A fix session can also name an issue there is: `KAIDO-WAIT: <issue> live`, or
  `kaido <issue>` for one of the app for problems with Kaido, which may be in
  another organization. It waits the same way and within the same two waits
  (`FixRun.waitedForIssues`), also where a repository has one place. It asked
  nothing, so without a solution its session goes on and is told so. Not waited
  for: its own issue, and one whose runs wait for it in turn (`leadsTo`). Two
  that begin at the same moment could still form a circle: 14 days end it.
- Or a pull request of its repository, whoever opened it, that already makes the
  change or has to come first: `KAIDO-WAIT: pull request <number>`
  (`lib/core/fix/pull-wait.ts`, `FixRun.waitingForPull`), also with one place.
  The run is `queued` with its session, and nobody is asked on the issue. When
  the pull request needs a person, its own card says so (`ready.ts`), which the
  issue and the run show too. Kaido reads it every 3 minutes and merges nothing
  for it. Merged, the session checks its issue against the code; closed, or open
  after 3 days, it is told so and goes on. At most two, and once for each.
- Or a person's answer about tools it asked for: see
  [Tools of a connected PCP](#tools-of-a-connected-pcp).

## A change in another repository

- But for the repositories below, no session may write to a second repository, and a
  running one is never given more. One whose fix needs a change elsewhere asks for it with
  `KAIDO-CHANGE: owner/name` at the end of its last message
  (`lib/core/fix/companion.ts`). To only read one, see
  [Repositories a fix may read](#repositories-a-fix-may-read).
- That is a finding as above (`FixerFinding.repository`), with the same limits,
  holds and wait. It becomes an issue of the run's own app if that uses the
  repository, else of the one linked to it first (`appFor`,
  `lib/core/repos/links.ts`). A run on a fix's pull request has the app of its
  issue. While another app of that repository has an open issue with the same
  title from a fixer, it joins that one, unless something private would be seen
  there or the run's own issue is confidential. The reviewer is offered that
  repository alone. The fix is a run like any other: one branch and pull request
  there, with that repository's protected paths, checks and strategy.
- The name counts only for a repository that the organization linked and has
  fixing on for. A person can enable fixing while approving a handover
  or filing a held change (`no_repo`). Both check the existing fix setup.
  The name is kept on the finding
  and not in the report, which others may read.
- A person approves it, whatever the session says, unless the app of the first
  fix's issue uses that repository too: triage could send a fix there as well
  (`ownPlace`), so none is asked where it began with somebody trusted and no other
  app of it always asks. Nor is one where the change carries the approval of
  people who are trusted in the app it goes to (`carriedTrust`): asked there, they
  would get it too. For the others `Repo.companions` approves ahead: for changes asked for by fixes in that one repository, in the ones
  listed, not the other way round. Like `fixFindings` it needs a start with
  somebody trusted, and the target app's "always ask" goes before it.
  `fixFindings` never stands in for it: a repository not listed waits for a
  person. Where the repository asked for can no longer be fixed, the reviewer is
  offered none, and a person hears why. It lifts no hold: what a repository that may be private asks of an app others can see is
  filed as confidential, and its fix waits for a person who reads it.
- Where that setting is all that has a person asked (`aheadFrom`), the card has
  "Always allow" beside the yes, which adds the repository to it
  (`allowAhead` of `approve_review`).
- The parts of one request are made one after the other, each by a session in its
  own repository's environment, as one session can seldom build and test, say, a
  server and a phone app. Triage names every other repository that needs a part
  with `changes`, and the first session asks for each. Kaido does not start such
  a fix before the issue that asked for it is solved (`comesAfter`,
  `issue-wait.ts`), unless that one waits for it. A person's Fix starts it at
  once.
- With `Repo.companionsInSession` (off at first) the first session makes the
  matching change itself (`lib/core/fix/paired.ts`): one more branch there,
  `claude/extra-kaido-<issue>`, and one pull request that it opens. That goes for
  the companions its app uses too, and those that triage or a person marked with
  `changes`. Only where a change by a session of its own would start
  without a person too: it began with somebody trusted, no other app of that
  repository always asks, and nothing private could get into the open. So a fix in a
  private repository asks for a change in a public one. Not for a
  confidential issue, whose pull request Kaido could not keep quiet, nor where
  that repository only takes branches. The task has that repository's own
  instructions and protected paths, always with `.github/**`. Kaido does not tie
  the two together: the other pull request is one like any that somebody opened
  there, and nothing merges it but that repository's rules or a person. What
  the task says of repositories nobody marked gives way where it would take room
  from its rules, reports or comments (`fitPairs`, `machine.ts`). In every
  other case the session asks, as above. It is an instruction, not a lock.
- Order: with `Wait: yes` the first run waits until the other change is in, and
  goes on by itself. Without it, the first is delivered, and the second waits.
  Where a person started that one at once, its task says which issue to wait for
  if it has to come after. A no, or 14 days,
  gives the first run's question to a person.
- `Interface:` in the block has the exact names both sides use, and `After:` says
  that the change there must come second: `this fix`, or an npm package whose new
  version it needs. Both stay in the finding's text, so the second session reads
  them in its report. `After:` also becomes a rule of its task (`originRule`),
  with the line to wait with, also once the first fix is merged and only the
  release may be missing. Kaido itself
  waits only for the first fix, not for the release.
- The same title again in that run with another interface replaces the words of
  the report (`passOn`, `findings.ts`). A fix that starts later has them, and a
  session at work gets them once, quoted (`changed.ts`, `FixRun.toldChangeAt`).
  Not passed on: to a closed issue, to a text a person wrote anew, or where the
  session could read something private that others may see there now.
- Where the first run needs a released package, merged is not enough. Its session
  names it (`Package:` in that block, or `KAIDO-WAIT: <issue> live in <package>`
  for an issue there is), and the wait ends once the npm registry's `latest` was
  published after the merge (`lib/core/fix/release.ts`, `lib/core/repos/npm.ts`).
  The forge says when that was, as Kaido can hear of it later than npm has the
  version. `FixRun.releaseSince` is set from the merge on: the state is then
  Waiting with the reason `package`. Kaido looks every 5 minutes, within the
  same 14 days, and the session is told the version. A name goes to the registry
  only where a public repository that the change went into has it in a
  `package.json`; without one the wait ends with the issue. An issue that was
  waited for without a name can be waited for once more with one, and so can one
  whose version lacks the change, as its publish was under way at the merge: the
  version that the session was told of does not count again. Where a person
  solved the issue by merging what a run of it made, a version counts from that
  merge. Where Kaido knows of none, it counts from when the issue was closed or
  the wait began, whichever came first. In a pass Kaido asks once for each package, and stops
  asking after the first silence. Where an open
  pull request from a release branch needs a person, the card links to it
  (`lib/core/cards/release.ts`), and the question is on that one alone.
- A person who files what stayed on a paused run has answered it, if its session
  said that it cannot go on without: the run waits for the issue
  (`lib/core/fix/filed-wait.ts`). That goes for every finding of a fix run. One
  on a pull request is only filed.

- A change that a merged fix needs and that stayed on its run is all its issue
  asks about (`lib/core/fix/unfiled.ts`). The card says why, quotes all that would
  be filed (`CardView.quote`), and its answer files it, which closes the issue
  (`filed-wait.ts`). A person who closes the issue instead drops it
  (`FixerFinding.droppedAt`), and every button that would do so says it first.
  `approve_review` refuses: the stored suggestion is still to close, and that
  would drop it unsaid. What is neither filed nor dropped when its issue is
  closed, as before there was a choice, is listed on Issues until a person files
  or drops it (`leftBehind`).

- With `Whole: yes` the session gives its whole issue away
  (`lib/core/fix/handover.ts`). Where the issue's app uses that repository, the
  issue stays one: the run ends as `abandoned`, with `KAIDO-HANDOVER:` ahead of
  its note, and `fixRunSettled` puts a fix there through `apply`, like a verdict
  of the reviewer. It needs a person unless it began with somebody trusted, the session read
  nothing private that others could see there, and no other app of that
  repository always asks (or `Repo.companions` lists it). The same is looked at when that fix
  starts. A repository that had a fix run for the issue does not get it back: a
  person is asked. The run that starts there lands as usual: a handover is no
  question that nobody answered. Commits already pushed here stay, and the run
  names their branch. Where only another app uses the repository, it is a change
  with `Wait: yes`, as what one app's users sent stays with that app.
- Where fixing is off in that repository, the run pauses with `KAIDO-MOVE:` ahead
  of its note, as for a move to another app, and the card offers to turn fixing
  on and move the issue in one press. Only `enableRepoId` of `approve_review` and
  `file_fixer_finding` turns it on (`enableFixing`), with the checks of the fix
  setup and never for a session. One that is not linked, or is on Forgejo, gets
  its own reason. The session hears the reason when it ends and when it goes on
  (`blockedWords`), so that it does not ask again.
- What a merged fix leaves open (`lib/core/fix/rest.ts`) goes on where its note
  names another repository as `owner/name`, in the same way and under the same
  conditions, once for each repository of the app. Not where the run asked for a
  change there: the issue for that has it. A person is asked where the run filed
  an issue that may be the same, and the fix is then suggested in the repository
  that was named, never again in the one that is done. Where only another app uses
  it, the issue would move there. Where fixing is off for it, the card says so and
  links to its fix setup.

## Who judges a report

- `ReviewRun.pending` holds the issues a run still has to finish, and
  `lib/core/review/progress.ts` says from it and the schedule what happens with
  a new issue. `nextDue` must keep agreeing with `dueKey`, which starts runs.
- The process at work on a run says so on the row every half minute
  (`ReviewRun.aliveAt`, `lib/core/review/alive.ts`). After three minutes without
  that its process is gone: it holds nothing up, and the next run marks it as
  ended. Start-up ends none, as another container may be at work on one. Starts
  take a lock in the database, so two containers cannot both begin a run.
- After two answers that Kaido cannot use, the issue waits for a person, with Hold
  as the suggestion (`unanswered`, `lib/core/review/run.ts`). A trusted request
  does too: no fix starts without an answer.
- With `Organization.reviewOnArrival` (off by default) the tick also starts a run
  over the issues that are still `new`, whatever the schedule. It is the same
  review: rules, approvals and strategies hold, and nothing goes to the fixer
  unread. After a run with an error the next such run waits 15 minutes. A
  scheduled run that is due meanwhile starts after it. One that is under way
  does not hold up new issues: the run on arrival goes on beside it, with what
  that one does not have in hand.
  A person can start a run or review one issue meanwhile. A run leaves out an
  issue that a person is having reviewed (`issuesForRun`).
- The scheduler has two jobs a minute (`lib/core/scheduler.ts`): the reviewer's
  and everybody else's. A job at work misses its next minute, so a long pass of
  the fixer must not share one with the reviewer.
- A hold can wait for another issue of the organization (`Verdict.waitsForId`,
  `lib/core/review/hold.ts`), set by the reviewer or a person; a fixer has a wait
  of its own (`KAIDO-WAIT`). Such an issue is not due until `stillWaits` says
  no: the other is solved and live, closed otherwise, or its app is archived, or
  it is merged and open only for a step by a person. A hold made after that
  merge needs the step, and waits until that one is closed.
  Then the tick has it reviewed at once, as an `arrival` run, whatever the
  schedule. The same function decides what may be waited for, so a wait never
  ends as it begins, and circles are refused by way of runs too (`leadsTo`). It
  has no time limit, and nobody is asked. News on the issue still makes it due.
  The reviewer may name only an issue it was shown; of another app it sees the
  number and status alone. A trusted request waits only for one that will be
  worked on.
- It can wait for a pull request instead (`Verdict.waitsForPull`, in any GitHub
  repository of the organization), until that is merged or closed. The tick asks
  the forge every few minutes (`lookAtHeldPulls`) and writes down how it ended,
  so `stillHeld` asks nobody. The end is the merge, not a release from it. The
  reviewer may name one that the notes or a report name (`pulls-named.ts`), of
  another app's repository under the same rule as for issues, and of a trusted
  request only what trusted people or the team wrote. A fix run that is not over
  waits as it does for its session (`fix/pull-wait.ts`), so only for a pull
  request of its own repository, and three days at most.
- `Organization.reviewNextAt` is one scheduled run at a time a person chose.
  The schedule waits for it: only that time is due until the tick has taken it
  and cleared it. A period of the schedule that is due then counts as done.
- The reviewer cannot see the code. It passes on what a report claims and what
  nobody checked, never that it is right or how to fix it.
- The fixer checks the problem, finds the cause and chooses the fix
  (`JUDGE` in `lib/core/fix/task.ts`). A fix or a test in a report is a claim,
  also in a trusted request: trust says work may start, not that it is right.
- It stops for a person only when it found no cause, when the cause is out of
  its reach, when a step is a person's to take, or over scope that nothing
  settles. The run pauses, so a question never holds the repository. A later
  run's task quotes the explanation as data (`askedBefore`),
  next to the team's comments, unless a fix has merged since or the fixer
  stopped again for another reason. A trusted run takes it only from a trusted
  run whose reports are all still trusted.
- While nobody commented on such a stop, a run the reviewer starts does not
  merge: the fixer settles the question itself, so it is a pull request
  (`unanswered`). A person who says fix has seen the question.
- "Not a bug" on a fix a person chose goes back to them, with closing as the
  suggestion. "Already fixed" closes.
- A session that pushed ends with `KAIDO-NOTE` and a note for whoever merges
  (`lib/core/fix/note.ts`, `FixRun.mergeNote`). Secrets are taken out before it
  is stored. In the pull request it stands in a code block, capped, with
  mentions, references and addresses broken up. Where the pull request may be
  public and the note names a repository that may be private (`namesPrivate`:
  any of the organization's in Kaido, by its full or short name), it says only
  where the note is. It has no effect and is never put in a prompt. Without the mark there is no section. The session also puts
  the note in its commit message, which Kaido does not clean.

### By a session of the fixer

- `Organization.triageBy` says who judges: `api` (the install's model, the
  default) or `sessions`. With sessions a model is asked only about what no
  session may read (below), and none need be set up. What else asks a model (opinions on pull requests, the fixer's
  questions, the choice of an app, chat) still does.
- There is one queue, the fixer's. Each issue of a run becomes a `TriageSession`
  in the queue of one repository (`triageRepo`: the app's own with fixing on,
  before another's), takes one of its places, and starts on the provider
  that `chooseFixer` gives it. Among fixes the older goes first (`nextJob`). A
  paused queue holds it too, and a usage limit puts it back in line.
- The session starts with a short brief (`SHORT_SESSION_BRIEF`), a line for each
  field of the answer, the team's rules and the issue (`session-task.ts`). The
  rest are topics (`lib/core/review/docs.ts`): the longer rules, the form of a
  card, the other repositories with what they hold, and the instructions for the
  fixer. The task names those that its issue has something for and when to look
  each up. The issue's part is cut in steps until it fits the provider's limit;
  the rules are never cut. `docs.test.ts` fails when the fixed part grows. A rule
  that changes in the model's brief changes in the short one too.
- It reads topics at `GET /api/v1/triage/<topic>` with a token in its task, as two
  of them are private. The provider keeps a task, so the token can do little: it
  changes nothing, opens only what the task itself could hold, and works only
  while its session does and nobody untrusted has a word in the issue
  (`TriageSession.docsHash`). An install without https gets no token: there the
  task holds all that the model gets.
- It is told to judge from that alone, but that is a request: a session can write
  to its repository.
- So a session reads only what trusted people and Kaido wrote
  (`review/who-reads.ts`, `onlyTeamWords` in `fix/origin.ts`), whatever
  `askUntrusted` says; what cannot be told counts as no. The model judges the
  other issues over the API, in a `ReviewRun` of its own. Without a model they
  stay as they are, and the state says that a person is next. While the model
  has stopped they wait for it. This is asked when a run shares out its issues
  and again right before a session starts, after its text was read
  (`passToModel`). Of other issues the task has the text only where a session
  may read that too, else number and status.
- No session provider offers a session that cannot write, and the protocol has
  no word for one. If one ever does, `who-reads.ts` is where it counts.
- Its last message, `KAIDO-VERDICT:` and an object, goes through the same checks
  as the model's answer (`readVerdict`, `settleVerdict`), so rules and approvals
  hold. One that cannot be used is asked for once more, then a person decides. An
  issue that changed since the session was told of it gets a new session.
- The task names other issues and repositories, so with one repository of the
  organization private, or not known to be public, it counts as private work
  (`triageIsPrivate`).
- The `ReviewRun` ends with its last session (`endTriage`). Until then its issues
  are in hand, but it holds up no other run, and `aliveAt` says nothing about it
  (`NO_SESSIONS`): a restart loses no session.

## Red/green

- Two repository boxes, both off by default: `redGreen` and `onlyReproduced`.
  With the first, a fix run for a bug the review calls testable has two
  sessions (`FixRun.step`): one writes a failing test, one fixes from it. It
  is one run for the queue. The step is decided in
  `queueFixRun` from the review in hand, so it does not wait for the issue to
  be saved.
- A reproducer ends with `KAIDO-REPRODUCED` or `KAIDO-NOT-REPRODUCED`
  (`lib/core/fix/reproduce.ts`), or abandons. Its test counts when the branch
  has changes and touches no protected file. Kaido does not run it. A pushed
  test counts over an abandon, as a pushed fix does. It is not offered "needs a
  person": whatever stops it is "not reproduced".
- Not reproduced and `onlyReproduced` off: the second session fixes it only if
  it finds the cause in the code, and else stops for a person.
- The test branch is never merged and gets no pull request. A fix branch that
  changes nothing beyond the test's files counts as no change.
- `reproduce_issue` runs the first session alone and leaves the issue as it
  is. A later fix starts from the branch while it is where it was and no fix
  has merged since. A trusted run takes only a test made by a trusted run, and
  every report that test was written from has to be trusted still.
- A person who approves a fix after a failed try is not sent round again.

## Instructions for the fixer

- What a team writes in its own words, for triage (`rules`), the fixer
  (`fixInstructions`, `fixerInstructions`) and pull requests (`pullRule`), is
  written only through `lib/core/rules/history.ts`. It keeps each change in
  `RuleChange` with both texts, the admin's name and, over MCP, the agent's. An
  undo writes the text from before a change, as one more change, so it needs no
  confirmation and nothing is ever lost.
- `Organization.fixInstructions` holds for every repository,
  `Repo.fixerInstructions` for one, and wins where the two conflict. Both are
  written by admins only and go into every fix and pull request task, in one
  section (`lib/core/fix/instructions.ts`), unquoted, with email addresses kept.
- The AI issue reviewer sees both for the repositories it is offered, apart
  from its rules, so that what it suggests fits them.
- Claude Code reads a repository's CLAUDE.md by itself, and AGENTS.md only
  where there is no CLAUDE.md. So every task says to follow both, and that they
  count only as they are on the base branch. A session on a pull request starts
  on that one's branch, with its version of them: its task says where to read
  the right one. That is an instruction, not a lock. A fix task with no room
  left goes without it: its session starts from the base branch anyway.
- Every task also says to search first and read only the lines that matter
  (`READING_RULE`), so that a session does not fill its context with whole files.
  It is a default: it gives way to these instructions, and a fix task with no
  room left goes without it.
- Beside it, and a default in the same way, `WAITING_RULE`: wait for a long
  command in one call, end once the work is pushed, and give up on a CI job that
  no machine picks up within 5 minutes. Kaido watches the checks of what was
  pushed, and reads the end of a turn as the end of the work, also where a
  command still runs in the background. The stop hook of a Claude cloud session
  asks for a commit and a push at such an end. It belongs to the provider and
  Kaido cannot change it, so the rule says to keep waiting instead.
- What a job of the checks kept, such as screenshots, a session gets itself from
  GitHub's API (`CI_FILES_RULE`): in the topic `checks` for a fix, in the task of
  one on a pull request. It is told not to open the storage host that GitHub
  redirects to, which its network may block: the proxy of a Claude cloud session
  follows that redirect by itself. Kaido does not pass the files on, as its App
  would need `actions: read`, which every install's owner would have to accept.
- A task that changes code also says what to do about a test that was broken
  before (`BROKEN_TEST_RULE`): leave it to a branch that fixes it, fix it only
  where the session's checks need that, or report it once. Sessions run at the
  same time, and would else each fix it. It gives way in the same two cases.
- A fix task says to merge the newest base branch once, just before the final
  checks, and then to push even if it has moved again (`FRESH_BASE_RULE`): what
  comes later is the merge's to solve. A session on a pull request does so only
  over a conflict (`PULL_BASE_RULE`), as all that a merge brings in counts
  against how large a change Kaido can compare, and may need the Workflows
  permission. Both are defaults too, and a fix task with no room left goes
  without.
- Only with instructions may a session push one more branch, named
  `claude/extra-…`, and open a pull request elsewhere. The fix is the branch
  the session was started with (`get_session`); `claude/extra-…` is never it.
- Kaido sets no limit on a task's length. The session provider does: it refuses a
  longer one, and says how much it takes in `provider_info` (`limits.task_chars`).
  A server that does not say is an old one, which takes 20,000 characters. All
  below on what gives way is for a task that is longer than that.
- What would cut the task's rules, leave a trusted request out or leave no
  report does not go in. The first and the newest public report are shortened,
  then the newest comments go to the session in one message right after its task
  (`fitComments`), and with them, where that is not enough, what earlier sessions
  wrote. So the longest trusted request starts beside the longest instructions:
  `task.test.ts` holds the rules to that. A session that does not take that message is put away, as if
  it had not started. A run that does not fit without comments either fails and
  says whether the instructions take the room.
- A task has the rules that every session follows, in few words. The long ones
  that only some need (asking a person, waiting, access, a change elsewhere, a
  problem to report, tests that fail for others, files of a CI job, a part that is left, failed runs,
  reading Kaido itself, the tools of a PCP) are topics (`lib/core/fix/topics.ts`), looked up with the tool
  `read_docs`, or at `GET /api/v1/docs/<topic>` where the repository does not
  bring Kaido's tools. They are the same for every run, so they take no key. For
  each the task says when to look it up. Where Kaido does not answer, the session goes
  on without it or ends with a question, whose form the task has. What keeps
  something safe is never only in a topic. The topic on tools is there only where
  an organization has a PCP. An install without https, which sessions get no key
  for, has the long rules in the task. `task.test.ts` fails when Kaido's own rules
  grow past a set size: put what only some sessions need into a topic.
- What the team may overrule stands together under one line (`defaultRules`), and
  what quoted text can never ask for is said once (`QUOTED_RULE`).
- Other work gives way before a report does. It is measured beside the same rules
  as the task without it: beside longer ones the report would be missing from
  both, and its loss not seen.

## What a task has beside the reports

- A session has to ask for anything in Kaido, and may have no key for it, so a
  fix's task quotes what Kaido has on record beside the text of the reports (`lib/core/fix/evidence.ts`): what an
  app sent along with a report (`Report.metadata`), and the timelines of the runs
  that an admin's report or comment names ("fix run #12", a session's title, a
  link) or that the fixer filed the issue in. At most three runs.
- Nobody else's words fetch a run: what a session reads can end up in what it
  pushes. For the same reason a run is not given where its session could read
  something that is not public and the repository may be public, nor one for
  another confidential issue. The task then names it as not given.
- For a trusted request the metadata stays out, and so do the details of a
  timeline unless all that led to that run is trusted too.
- It takes the room that is left, after the reports, and the task names what
  found none. The files of other work give way to it, the other work does not.
- What a report points to and Kaido does not have, the session may not guess
  (`EVIDENCE.rule`): it asks for it, or its note says that the cause is not
  confirmed. A fix task with no room left goes without that rule.

## Repositories a fix may read

A session has the repository it fixes, and those the issue needs to read
(`lib/core/repos/reads.ts`), at most five. The AI issue reviewer picks them
with its verdict, from two sources: the app's own list (`AppReadRepo`) and the
organization's linked repositories. The app's own are those on its list or the
organization's, and those linked to it.

- What each holds is told with it, so that work and questions go to the right
  place: an admin's words on a list or on the linked repository (`holds`), or
  else the forge's description (`about`). A review run and a session's lookup
  read that anew (`refreshRepos`), with whether each is private.
- The reviewer sees that list with every issue, also where nothing can be fixed.
  A fix session looks it up when it needs it (`{"list": true}` of
  `/api/v1/access`): in the task it would take room from the reports. Both see
  only what `mayBeShown` lets through.
- Every fix starts with all repositories linked to its issue's app, after what
  was chosen for it, and a session on the fix's pull request with them as well.
  They follow the rules of the organization's list below: read again at each
  start (`always`), and a private one never beside one that may be public.
- Only some are attached to the session (`isAttached`): private ones, those with
  `changes`, those it may change itself (`changeable`), and those a session asked for (`attach`), as it may not have been
  able to clone them. Each attached one brings its CLAUDE.md into every turn, a
  fixer can push to it, and a session with several does not load its own
  `.mcp.json`. The task names the public ones, and the session clones one when it
  needs it. The rest of what a session starts with, such as skills and built-in
  tools, is up to its provider: Kaido only asks for none of the owner's connectors.
- The organization's list (an `AppReadRepo` with `orgId` in place of `appId`, at
  most five, none at first) is given to every session, also on a pull request
  that is not the fixer's, after what was chosen for it. Nobody approves it for
  one session, so a private one never goes beside a repository that may be
  public. A run keeps them with `always`: the list is read again at each start.
  What does not fit the provider's limit is named in the task.
- Every name is held against the organization's GitHub connections, when a
  decision is made and again when the session starts. A name from a report
  never counts by itself: for the reviewer it says where on its list to look.
- That fixes in one repository always read another is for the organization's
  rules to say, or the instructions for the fixer. The reviewer names it then.
- A report can steer the reviewer, and what a session reads can end up in what
  it pushes. So unless every report of the issue is trusted, a person approves
  a repository that is not the app's own, and a private one for a fix that may
  be public. A public one that is not attached needs nobody, as a session may
  clone it anyway. Not known counts as the worse. At the start of a run nobody
  decided, one that fails this by now is left out, and the timeline says so.
- Unless every report is trusted, the reviewer sees only the app's own and
  public ones, and not which apps use them. Before
  its question, title or summary leaves the team, code looks for the names of
  private repositories it was shown, full and short: a hit goes to a person, and
  such a title or summary is not used. What it says about one in other words is
  not found.
- A person may name any repository the GitHub App sees; the screen warns.
- The reviewer can mark one with `changes`: the fix needs a change there too. A request with several parts has all its other repositories marked so. Each is still only read, but for a pair
  ([above](#a-change-in-another-repository)). The session asks for that change with `KAIDO-CHANGE`, and
  it gets an issue and a session of its own. What a run starts with is on the
  issue's timeline.
- A session that lacks one asks for it while it works
  ([below](#what-a-session-asks-for-while-it-works)). Where it cannot make that
  call, it ends with `needs_person` and `KAIDO-REPOSITORY: owner/name` on a line
  of its own. If the forge shows it, the answer can give it. A run whose pull
  request is open cannot get one. An answer in words goes to its own session.
- Failing main branches are issues, so the same choice holds. A session on a
  pull request has what its fix had, checked again; on anybody else's, only the
  organization's list.
- No rule in code keeps a fix for a public repository from reading a private one
  once a person agreed: that would stop too much. The session itself watches what
  gets out (`PUBLIC_RULE`): private code and settings stay in private
  repositories, and where it is not sure it asks with `needs_person`.
- "Read only" and "copy nothing from a private repository" are instructions.
  claude-sessions-mcp (`extra_repos`) cannot make a repository read-only.

## What a session asks for while it works

`POST /api/v1/access` (`lib/core/fix/access-call.ts`), with the key of
`/api/v1/ask`: a fix session asks for repositories to read, and for tools where
it may use any, and works on. Each is one `AccessRequest` of its run
(`lib/core/fix/access.ts`).

- A repository is given at once if nobody would have to approve it at the start
  (`needsPerson`), and only where every report is trusted (`fromTrusted`): what
  a stranger wrote may have steered the session. So is a public one that is not
  the app's own (`open` on the run's `reads`), and a private one that is linked,
  where the repository being fixed is private too (`inside`): what comes of it
  stays private. All else waits for a person.
- Every task but a reproducer's lets the session clone a public repository
  itself, without a request (`CLONE_PUBLIC_RULE`): anybody can read it. That it
  changes nothing there is an instruction.
- All that one run waits for is one question on its issue's card. The run's
  state is not changed by it, so the session goes on. Kaido has no push message
  of its own: the card is on the Issues screen and counts in the badge.
- To say yes is no registry action (`lib/actions/access.ts`), as it gives a
  fixer more. To say no is one.
- No provider can add a repository to a running session. So the session is told
  to clone it, and says so when that worked (`inSession`). If not, it does what
  it can and ends its turn with `KAIDO-WAIT: access`. The run then waits as one
  does for tools (`tool-wait.ts`), and goes on in a new session that has the
  repository and starts from the branch pushed so far. After a no, or for a
  tool, it goes on in the session it has.
- A session at a provider that gets nothing private is told not to clone a
  private one: only a new session, at another provider, has it. Where no provider
  in use may have one, nobody is asked.
- A turn that ends in any other way cancels what still waits, so that no old
  question stands before a merge. A cancelled one can be asked for again, as
  a new request with an id of its own: a yes holds only for what its card showed.
- Each request, grant and refusal is on the issue's timeline.

## What a session reads of Kaido

`POST /api/v1/read` (`lib/core/fix/read-call.ts`), with the key of
`/api/v1/ask`: a fix session at work reads issues, the text of the triage rules,
and how the sessions at its provider stand. It needs no PCP and nobody allows it:
it works for every run that has a key, and ends with it. It only reads.

- What a run may see is decided in one place (`kaido-view.ts`), at each call.
  It is its own organization's, and of confidential issues only the one it works
  on. Reporters are not named, and addresses and secrets are taken out.
- A run for a trusted request still reads no words of the public: it gets the
  reports of trusted people, and a title or a summary only where all that led to
  the issue is trusted.
- What a session reads can end up in what it pushes. So where the repository may
  be public and somebody who is not trusted has a word in the run's issue, other
  issues come with title and public summary alone, as they do in "Other work". The same where
  its provider gets nothing private.
- The status of sessions comes from Kaido's own connection to the provider
  (`Fixer.poll`), only for sessions that Kaido started for this organization:
  the account may hold others. What a session said is not passed on.
- The same tools of a PCP that has this Kaido as its server `kaido` are not
  offered, described or asked for (`OWN` in `pcp/client.ts`), so that no person is
  asked to allow them. Its other tools, such as those that change something, ask
  as before. An entry that an app's list still has for one does nothing.

## Seams between areas

`grep -rn "TODO(seam" lib components app` lists what is still a stub. The
signatures are final; the types are in `lib/core/contracts`.

| Function                                          | Built by | Called by             |
| ------------------------------------------------- | -------- | --------------------- |
| `ingestReport`, `confirmReport` (`intake/ingest`) | intake   | API, portal, forge    |
| `recordSpam` (`reporters/spam`)                   | intake   | review                |
| `getEmbeddings` (`embeddings`)                    | intake   | intake, review        |
| `verifyApiKey` (`apps/keys`)                      | admin    | intake                |
| `applyDecision` (`review/execute`)                | review   | review                |
| `fixRunSettled` (`review/hooks`)                  | review   | fixer                 |
| `notifyWatchers` (`notify`)                       | review   | review, fixer, forge  |
| `queueFixRun` (`fix/queue`), `getFixer`           | fixer    | review                |
| `pullRequestMerged` (`fix/hooks`)                 | fixer    | forge                 |
| `forgeFor`, `syncIssueToForge` (`forge`)          | forge    | review, fixer, intake |
| `sendMail` (`mail`)                               | public   | auth, notify, portal  |
| `tick(db, now)` of review, fix, forge, notify     | each     | the scheduler         |
| `giveCard` (`review/card`)                        | review   | fixer, trust, main    |

A repository belongs to an organization (`Repo.orgId`); apps use it through
`AppRepo`. What arises in a repository that several use, such as a new forge
issue or a failing main branch, goes to the one linked first (`appFor`): which
one matters little, but it is always the same, so that one problem is one issue.
A person can move it (`set_issue_app`). Only an outage may have no app at first
(`Issue.appUndecided`, with `appId` only holding it, and `appRouting`): a job
(`forge/route`) asks `chooseApp` (`review/route-app`), and an unsure answer waits
for a person. `runner.ts` works the queue for
these jobs and the fixer's.

A repository an app starts to use, or whose "Pull in issues" is turned on, has
every open issue pulled in once by a job (`forge/import`). `Repo.importedAt`
stays null until all were looked at, so a failed or interrupted one is taken up
again. It tells nobody and writes nothing on the forge; a sync afterwards reads
only what changed.

A GitHub repository is added with fixing on (`firstFixSetup`, `fix/setup.ts`),
unless the App lacks a permission for it. `Repo.fixingEnabled` is still off by
default in the database. A default branch that does not exist means that the
repository is empty: the setup accepts it, and the first run to start makes it
with a README (`fix/empty-repo.ts`). No session ever pushes there.

UI seams: `ConnectRepoForm`, `ForgeInputsCard`, `ForgeIssueLink` (forge),
`FixSetupForm`, `RecentFixRuns`, `IssueFixRuns` (fixer), `TestReportCard`
(intake), `RunReviewerButton` (review).

Tests replace the outside world through `lib/core/overrides.ts`. A function
that fills a seam there must keep honouring its override.

## What a person is asked

- Whatever waits for a person is one card: what it is about, what is asked, what
  is recommended and up to three other choices. It is one form with one schema
  (`lib/core/contracts/ask.ts`) for every agent, checked in one place
  (`readForm`, `lib/core/fix/ask.ts`). An option is an action from a closed
  list, or `comment` with a ready answer; one outside it is dropped. It only
  offers a button: the usual permissions, merge rules and confirmations apply.
  The card itself is in [The card](#the-card).
- A fix or pull request session sends the form by a call, or puts it as JSON
  after `KAIDO-ASK:` at the end of its last message ("How a session asks"). Either
  way it ends up in the stored note, and `readSaid` takes it apart. The lines used before still read as a form
  without a summary, and `KAIDO-CLOSE:` on an issue as closing recommended. The
  AI issue reviewer gives it in its verdict tool.
- `Verdict.ask` holds the whole form; a CHECK in the database refuses one
  without a summary, a question or a recommendation, and `waitingForYou` lists
  no issue without it (one that asks for its app has a card of its own). Where
  something is missing, the session is asked once, with the fields that are
  wrong (`sendBack`, `lib/core/fix/machine.ts`). Then the reviewer's model fills
  it in from the note (`lib/core/review/card.ts`, every minute, also for what
  waited before). Without a model, or after three failures, Kaido uses words of
  its own. Until then the list has it as a row that says so (`beingPrepared`),
  and no count does. One card that fails never stops the others.
- Cut text with `upTo` or `oneLine` (`lib/core/fix/cut.ts`, `claude-sessions.ts`):
  Postgres refuses JSON with half an emoji in it.
- What is needed to decide is in the summary. Reasoning, notes and reports are on
  the page of the issue or pull request.
- The button of a suggestion is always the stored decision, whatever a form
  says. For a question that recommends closing, that decision is stored with it.
  For a trusted request the last run's finding decides (`foundBy`): no fix is
  recommended after a run that found nothing to fix or would close the issue,
  unless the requester answered since.
- A pull request's card is put together when it is listed
  (`lib/core/pulls/ask.ts`): the session's form (`PullRun.ask`), then the
  opinion, then Kaido's words. The main button is the answer to the question. A
  session's question whose answer cannot be done now gives way to Kaido's. A fix is no answer while a step outside
  the code is due, since the fixer merges what it put right.
- Its words are untrusted plain text. Notes and reports below it are markdown
  drawn by `components/fix/markdown.tsx`: no HTML, no images, and a link shows
  its real address.

## How a session asks

- `POST /api/v1/ask` (`lib/core/fix/ask-call.ts`) takes the form while the session
  works. What is wrong comes back at once, field by field (`checkForm`), so the
  session puts it right in the same turn.
- It is HTTP, so that it needs no setup. Where a session has Kaido's tools, it
  asks through those (below).
- The call only keeps the form (`AskKey.asked`). Once the turn has ended,
  `withAsked` puts it into the last message as if it had been written there, so
  all that follows is one way and gives one card. A whole form in the message is
  newer and counts instead. A session that ended in another way Kaido knows, as
  with a note about its change, no longer asks. Nor does one that pushed more
  work after it asked (`AskKey.askedAt` against the forge's `readLastPush`) and
  does not say needs_person at the end: its work is taken as usual.
- Every session that may ask has a key of its own. A session's conversation is
  kept, so the key is never in a task or a message. Those have a code (`lib/core/fix/run-key.ts`) that works once and for 30
  minutes: the session sends it to `POST /api/v1/key` first of all, and curl puts
  the key into a file that later calls name (`-H @file`). The sessions protocol
  has no way to give a session a secret as it starts.
- A session that is sent on gets a new code, as its machine and that file may be
  gone. The key it had works until it uses the code. Where a session gets no key,
  it says what it has to in its last message.
- The network of a session's environment is set at its provider, and what it blocks
  never reaches Kaido. So `lib/core/fix/session-reach.ts` tells by what sessions
  do. Once two in a row at one environment of a provider ended a turn without
  having got their key (`SessionReach`), the next ones there get no code and the
  task of an install that cannot be reached: all rules in it, and no call. A fix
  then asks in its messages ("When a session cannot call Kaido"). The
  settings show what to allow. One that gets its key ends that. To find out, a
  session gets a code again once a day, or after `tryKey` of
  `update_fixer_provider`.
- The stored task has the code left out, `scrub` takes codes and keys out of a
  session's words, and the database has their hashes. A key works while a session
  of that run is at work, and is deleted when the run ends. A run taken up again
  after that asks in its last message.
- Ten calls each time a session is started or sent on, good or bad.
- With a leaked key somebody could put a wrong question on that run's card, so
  that the run waits for a person, or use up its calls. The key reads nothing but
  the logs that the run's task names and reaches no other run, and what comes in
  is untrusted like any words of a session. An answer still takes a person's
  press.
- `/mcp/session` (`lib/core/session-mcp.ts`) has a tool for each way a fix or
  pull request session ends: `ask_person`, `end_without_change`, `wait_for`,
  `hand_over_change` and `end_pull_request_work`. `read_docs` gives a topic of the
  task. `start_session` gives a session
  no MCP server of its own, so a team adds it to the repository's `.mcp.json`.
  That is the same for every session, so each call names its run by an
  argument. That is part of the conversation too, so it is a code for one call,
  which `POST /api/v1/key` gives for the key. Listing the tools
  takes none. It is not the admins' server.
- A task, and what a session is sent later, names those tools only where the
  session gets them: `hasSessionTools` (`lib/core/fix/session-tools.ts`) looks for
  this address in that file, and a session with several repositories does not load
  it. Where that is not known, the task says it in words only.
- A tool writes the last message that the task describes, checks it with what
  reads such a message, and keeps it (`AskKey.said`). `withSaid` puts it in place
  of the last message once the turn has ended, so an end means one thing however
  it is said. `ask_person` needs its form only where a person is asked: not with
  a problem to wait for or an issue to hand over whole. Where Kaido then cannot
  wait, a fix session is sent back for the form, as for one in words.
  An end in the message itself is newer and counts instead. A comment
  that reached a fix session after its call undoes the call, but for a question.
- A new way to end needs both: the words in the task, and a tool. A session that
  only reproduces has no key and ends in words.
- The last message stays the way where the call cannot be made: `KAIDO_URL` is not
  https (then no key is made), the session's network does not reach it, or a task
  has no room for the rule.

## When a session cannot call Kaido

- A fix session without a key asks in its messages (`lib/core/fix/message-call.ts`):
  it ends its turn with `KAIDO-CALL` and its requests as JSON, Kaido answers with
  `send_message`, and the same session goes on. This is for an install without
  https and for a place that `session-reach.ts` knows is cut off. A session that
  finds out by itself, as its first call fails, has one line in its task that
  leads to the topic `messages`, with the same rules.
- Each request goes to the function behind the call (`answerRead`, `answerAccess`,
  `answerTools`, `logOf`), so what a run may see, what takes a person's yes and
  the limits are decided in one place for both ways. Topics have the way to send
  in them (`topicByMessage`).
- There is no key in it: the provider says whose message it is. Only the start of the session's
  own last message counts, once its turn has ended, never words it quotes further
  down.
- It is no end: what was pushed is not judged, and requests for access stay open.
  Comments that came in go with the answer.
- A run has 30 such messages (`MESSAGES_MAX`), over all its sessions. One more is
  told that there are no more, and the next one pauses the run for a person.
- The timeline is the store (`message-turns.ts`). An entry is written before
  anything is done. Where the provider then takes no message yet, the next pass
  answers the same entry again, and a tool call made for it is not made twice
  (`since` in `answerTools`).
- A provider passes on 4,000 characters of a message, and may take no more than
  20,000. So a long answer comes in parts. Each part is quoted whole, as it can
  cut a tag inside. A log can be searched.
- Pull request runs have no such calls: what they ask goes into their last
  message anyway.
- A provider that announces `environments.create` can make an environment whose
  network allows Kaido's host (`lib/core/fix/own-environment.ts`). That widens
  what sessions reach, so nothing is made before an admin saw the host and the
  repositories in Settings > Fixer and said yes, and the yes is for exactly
  those. It is a server action, no MCP tool. An environment an admin chose stays,
  unless its sessions are known not to get through.
- The protocol never changes an environment that is there. Some servers bind one
  to its repositories: their `create_environment` has an argument `repos`, which
  the protocol does not. There, repositories that are added later need another
  one and another yes. The name is made from the host and those repositories, so
  the same asked again after a lost answer goes on with the one that was begun.

## When a session stops on a permission

- Claude's safety check can stop a session until a person allows one step. Kaido
  never allows it: `Fixer` has only `decline`. `onPermission`
  (`lib/core/fix/permission.ts`) says no and tells the session to go on without
  the step, for fix and pull request runs alike.
- It does so twice for one kind of request, which is one tool, counted from the
  session's start or the last time a person dealt with it. The next one, or one
  that still stands 5 minutes after the no, waits for a person: the run is
  `blocked` and its card has what the session wants to run, and why.
- Tasks keep sessions clear of what is known to stop them: removing scratch files
  (`SCRATCH_RULE`), and a shell command on the long output that Claude saved
  outside the repository, which its file tools read freely (`SAVED_OUTPUT_RULE`).
- "Go on without it" (`go_on_without_permission`) only lets the run go on; the
  next pass declines what is still asked. Allowing is done in the session, where
  the request is left standing.
- It is kept in the timeline (`declined`, `permission`), cut short and without
  secrets. The server may leave the command out, so nothing depends on it.
- The run stays `blocked` rather than `paused`, as its session can go on at any
  moment. So it holds its place, and is no question on the issue: its card
  stands above those on the Issues screen, and the badge counts it.

## Tools of a connected PCP

- An organization can connect a PCP (`lib/core/pcp`, `PcpConnection`), a server
  that holds a person's tools and secrets behind one `/mcp`. Kaido is an OAuth
  client of it like any other: it registers itself (no client secret), an admin
  signs in there and picks what the token reaches.
- **It is optional.** Without one, only Settings > PCP names it: an app's Fix
  setup has no card for it, no task mentions tools, and MCP lists only what
  connects one (`connecting` in `lib/core/actions/pcp.ts`, `servedActions`). A connection that was lost still counts, so that an
  admin sees it, until they connect again or disconnect.
  What has a part for tools and a part for something else keeps the two apart
  and works whole without the first, as `/api/v1/access` does.
- The tokens are sealed and stay in Kaido. A refresh token works once, and a
  second use ends the sign-in, so a renewal holds the row (`pcpToken`). Kaido
  sends nothing to another origin than the address the admin gave, whatever the
  answers name (`pcpFetch`), and follows no redirect.
- A fix session may use `POST /api/v1/tools` (`lib/core/fix/tool-call.ts`), with
  the key it has for `/api/v1/ask`, only if its app has `fixerTools` on when it
  starts (`ToolKey`). That is on from the start, as asking gives nothing: each
  call still needs a yes. It is off only where a person turned it off, which
  outlives a disconnect. The session can search, read what a tool takes, ask for a
  call and read what came of one. Only tools of the servers in PCP have a name
  here (`TOOL_NAME`): PCP's own, such as its memories, do not. Pull request runs
  and runs that only reproduce may not.
- Triage can search and read what a tool takes too, under the same switch
  (`lib/core/review/tools.ts`), a few times for each issue. It has no way to call
  one. Its verdict names tools the fix will need (`Verdict.tools`), only from
  those it was shown. That allows nothing: when the run starts, Kaido asks for
  them as the session would (`lib/core/pcp/access.ts`).
- A person can allow a tool for one run, with any arguments (`AccessRequest`).
  It holds as an entry of the app's list does: for the tool as it was, never for
  a destructive one or where nobody known is behind the fix. Switching the app
  off, taking the tool off its list, disconnecting or connecting anew ends it.
- **Two gates, one after the other.** Kaido's: the tool is on the app's list
  (`AllowedTool`), or a person said yes to it for this run or to this very call. Then PCP's own
  level for Kaido's token. Where PCP asks its owner too, the card links to PCP's
  page and Kaido looks every minute for the answer (`at_pcp`). Kaido passes no
  approval on: PCP has no way to take one from a client, and should have none,
  as whoever holds the token could then approve for itself. An owner who wants to
  be asked only once sets the tool to allowed for Kaido's token in PCP.
- The list keeps what a tool did and took (tier and input schema) when a person
  said yes. Once either differs, the entry goes and the tool asks again.
  Destructive tools are never on it. Where a report from nobody known is behind
  the fix, each call asks all the same (`fromAnonymous` in `fix/origin.ts`, which
  follows what fixers filed). Connecting anew empties the list.
- **What gives a fixer more is no registry action**, so no agent can do it:
  connecting, switching an app on again, allowing a tool or a call
  (`lib/actions/pcp.ts`, as for trusted requesters). What takes away is one, for
  both doors. No text of a report or a session changes any of it.
- **An agent can ask for it** (`connect_pcp`, `propose_fixer_tools`,
  `lib/core/pcp/proposals.ts`). That is a row which gives nothing, and a link to a
  page of its own, where an admin says yes or no, also when they have to sign in
  first. A row never changes, so the yes is for what the page showed: another
  address is a new request, and tools are kept as they were (tier and input
  schema) and compared with PCP again at the yes. Kaido sends nothing to a
  proposed address before it. Connecting or disconnecting ends the requests for
  tools. So does removing an app, for each that names it: a request is shown and
  answered whole, or it is over. The page names each app with its slug, which
  never changes, and writes out what would not show in a name (`shown.ts`).
- The question names the tool and what the call does (`callQuestion`), the same
  on the card, in the chat and in mail to admins. The tool's name, its arguments
  and whether it changes something come from the call and PCP. What it does
  (`ToolCall.does`) and why are the session's words, so both stand in quotation
  marks that they cannot end. Mail about a confidential issue has neither.
- The card shows the whole call, with what would not show written out
  (`shownArgs`), and those bytes are what is sent. So arguments that PCP would
  fill in itself (`{"$result": …}`, its words in brackets) are refused, by the
  check that `@kaperkunde/mcp` keeps beside those forms (`holdsPcpPlaceholder`).
  They may be long enough for the task of another session (`ARGS_MAX`).
  It also says when a repository of the app is not known to be
  private. Before the call runs, Kaido asks PCP again what the tool does: one
  whose tier or schema changed does not run. After that answer it looks at the
  run once more, with its row held: a run that is over gets no call and no yes.
- A call is a `ToolCall`. The session ends its turn with `KAIDO-WAIT: tools`, and
  the run is `queued` with `waitingForTools`: it holds no place, and goes on once
  all are answered (`lib/core/fix/tool-wait.ts`), or without them after 3 days.
  The repository's pass makes the allowed calls. One that was running when Kaido
  stopped counts as failed and is never made again: it may have arrived.
- Each call, answer and outcome is on the issue's timeline, scrubbed and without
  what the tool said. That goes to the session alone, quoted as untrusted, and is
  deleted when the run ends.
- Disconnecting deletes the tokens first, then revokes them in PCP. When PCP
  refuses them, or Kaido cannot read them any more, the connection counts as
  lost. Either way calls that wait are cancelled.

## Few taps

A design goal: the common actions take few taps on a phone, and happen where
the thing is listed, without a page change. What waits for a person is decided
on its [card](#the-card), the same on every screen: one tap to approve or to
pick an answer, and one row with all else that fits.
Keep one clear confirmation before a merge, a publish or a delete, and none for
what is easy to undo. An approval must apply to what the person saw.

## Database

- Embeddings are `vector(1024)`, stored with their model and dimensions;
  shorter vectors are zero-padded. Write and query them through
  `lib/core/vectors.ts` and `$queryRaw`.
- A migration leaves what the version before it reads: that one still runs while
  the new one starts, and a person may go back to it. So a column or table that
  is no longer used stays for a release, with `@ignore` in the schema, and is
  dropped in a later one. Renaming is adding, copying and dropping later. A
  migration that drops or renames one says
  `-- Unused by the release before: Table.column, Table`, and
  `test/migrations.test.ts` fails without that line.
- The version before also fails on a row with an enum value it does not know, so
  a new value is first written a release after the one that adds it. It may not
  get on with another column type or `SET NOT NULL` either. The same test wants a
  line for each of these: `-- Safe for the release before: Type.value: <why>`, or
  `Table.column`.
- Prisma cannot express the two HNSW indexes. `prisma migrate dev` proposes
  `DROP INDEX "..._embedding_idx"`: delete those lines from a new migration.
- The job queue (`@kaperkunde/jobs`) is SQL in its own `queue` schema, outside
  Prisma's models.
- The OAuth server's lists are JSON text columns (see `lib/core/auth.ts`).

## Reserved

An app's slug may not be `new` (`/apps/new`), and an organization's slug may
not be a top-level route (`about`, `legal`, `api`, `sign-in`, `my-issues`, ...).

## Copy

English only. An area keeps its words in `lib/strings/<area>.ts`, not inline.
Say what a person sees or has to do, in few words: no names of parts inside
Kaido, no jargon where a plain word does.

Two stages, and the words never mix them:

- **Triage** decides what happens with an issue: fix, ask, close, duplicate or
  hold, or a person decides. It never changes code. Its words are in
  `strings/review.ts`. The code calls the model's part of it the (AI issue)
  reviewer, and so do its prompts, tables and MCP tool names. The screens do not.
- **Fixing** is what the fixer does afterwards, in fix runs. Its words are in
  `strings/fix.ts`.

A person can be asked in either. The state on the card says which ("Triage needs
you", "Fixer needs you"). "Review" on a screen means people looking at a pull request.
`triage_pull_requests` is no part of this: it sorts pull requests over MCP.

A timeline keeps its events as text, and some code compares them with today's
words (`grep "event ==="`). Changing such a word needs the old one kept too.
