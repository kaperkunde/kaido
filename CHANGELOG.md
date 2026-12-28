# Changelog

The newest changes are in [changelog/](changelog), one file each, until a release
moves them here. Add new ones there, not in this file.

## Unreleased

- Pull requests that are ready can be tested together: Kaido merges them into
  one temporary branch, runs the slow checks there once, and lands all of it as
  tested. When that fails, it tests each half until the one that fails is found;
  that one goes back to the fixer and the rest still merges. Off by default. To
  turn it on, name the slow checks in the repository's fix setup, add the lines
  shown there to the workflow, and run the trial. The pull request list shows
  who is in a batch and lets you take one out or stop it. Over MCP: `batching`,
  `batchMax` and `slowChecks` in the fix setup, `batch` in
  `list_pull_requests`, and `try_batching`, `take_out_of_batch` and
  `stop_batch`. New migration.
- Software that people run themselves can send reports straight to Kaido without
  an API key: `POST /api/v1/apps/<org>/<app>/reports`, for every app whose portal
  is on, by the portal's settings and limits. The answer says whether the person
  has to confirm their address first. See docs/intake-api.md, "Without a key".
- On the card of an issue that waits for you, a reason that is cut short with "…"
  now has "More" right below it, which opens the whole text in its place.
- A fix or a merge you asked for is no longer given up because its checks are
  still queued for a machine. The 60 minutes count only while a check runs; a
  queue may take 3 days. Meanwhile it says "Its tests wait for a free machine",
  needs nobody, and lets other fixes start. Fixes that ended with "CI did not
  finish in time" go on by themselves once those checks are in: they merge, or go
  back to the fixer. Over MCP: `waitsForMachine` on fix runs and
  `get_pull_run`.
- Kaido's opinion on a pull request no longer says that a library is unused
  because GitHub's code search found nothing: that search does not cover every
  repository. Kaido then reads the files of the base branch. Where it can't, the
  opinion says "I couldn't check where this is used" and never recommends to
  close. Open pull requests for which it said merge or close are looked at
  again, about ten minutes after the update. New migration.
- A pull request that changes a workflow can now be merged with a press on
  Merge. GitHub wants the App to have the "Workflows" permission for that: new
  Apps ask for it, and an existing one needs two steps by hand
  (docs/self-hosting.md, Forges). Until then the card says so with links in
  place of a Merge button that fails, and a merge that waits goes on by itself
  once the permission is accepted. "Check access" names it when missing. To
  merge such changes on GitHub only, turn that off in a repository's fix setup.
  Other refusals show GitHub's own reason, and a merge that lacks a required
  review now waits for it. "More" on a card opens the text in its place, and
  protected files are named once. Over MCP: `block` on `list_pull_requests`,
  `get_pull_run` and `merge_pull_request`, `mergeWorkflows` in the fix setup and
  `check_workflow_permission`. New migration.
- Issues has the AI issue reviewer in one line above the list: run it now, plan
  the next run, and whether new issues are looked at as they come in. A planned
  run happens once, for example when new usage becomes available; the schedule
  waits until then and goes on afterwards. Rules can plan it too, and Overview
  shows it. Over MCP: `set_next_review`, and `nextAt` and `nextByHand` in
  `get_review_schedule` and `get_overview`. New migration.
- An admin who is signed in no longer has to type and confirm an address to
  report something on the portal: the report is sent with their own, as for a
  signed-in reporter.
- A card that asks whether the fixer may work on an issue shows what the issue
  is about and the question, without the reviewer's notes in between. They are
  under "Reasoning, notes and reports". What matters to the answer stays, such
  as a repository the fix would read. Cards that wait for a fix of something the
  fixer filed are cleaned up. New migration.
- An emoji where the output of a failed check is cut no longer keeps a fix or
  pull request run from being saved, and so from going on.
- The first admin's password is no longer deleted when they first sign in with a
  link by email. Settings, Admins has "Your password", to change it or to set one
  again where it was deleted; that signs you out in every other browser. Reports
  filed with an admin's address no longer use up that admin's sign-in links. New
  migration.
- People who report something on the portal now have an account. Confirming a
  report signs them in on that browser for a year. "My issues" lists what they
  filed, and further reports need no confirming, except from a trusted
  requester's address. Every public page has "Sign in" at the top right, for
  reporters and admins, in place of the admin link in the footer; who is signed
  in gets a link to their issues, the admin or both instead. A link never
  replaces the session of another address unasked. An address gets at most five
  sign-in and confirmation mails an hour, all together. Adds a cookie,
  `kaido_reporter`, which your privacy notice may have to name. New migration.
- A fix or pull request session that stops because Claude wants a person to allow
  a command now gets past it by itself: Kaido declines the command and tells the
  session to go on without it. It never allows one. After two for the same tool
  the run asks you, with what the session wants to run, why it was stopped, and
  "Go on without it" or "Stop the fix"; to allow it, open the session. The
  timeline shows each declined one. Sessions are told to keep scratch files out of
  the repository. Over MCP: `go_on_without_permission`, and `permission` on
  `get_fix_run`, `get_pull_run` and `fixer` in `list_pull_requests`.
- A fix or pull request session now sends its question to Kaido while it works,
  with a key for its run alone, and hears at once which fields are wrong. Its
  last message stays the way where Kaido cannot be reached; docs/self-hosting.md
  says what the network has to allow. New migration.
- What waits for you: an emoji where a text is cut no longer keeps cards from
  being shown, and one card that fails no longer holds up the others. After a
  fix run that found nothing to fix, or would close the issue, closing stays
  recommended, also after Hold and another review. An issue whose question Kaido
  is still preparing is now listed as a row that says so (over MCP: `preparing`
  in `list_review_queue`). Cards are shorter: Hold, Comment, Another answer and
  Other decision are behind "More", and a line below the buttons is there only
  where it adds something. Notes show tables, italic and nested lists.
- On a pull request's card the main button is now always the answer to the
  question above it. Where that is not a merge, a fix or a close, no button is
  the main one.
- A pull request's card now says first what is next and whose move it is: what
  you are asked, or "Nothing for you to do now" with what it waits for. Why and
  the buttons follow, and checks, the fixer's work and links moved below them as
  background. Where a fix run waits for your answer, the card links to it. The
  fixer's note, on the card and in the pull request, starts with what changes
  for people who use the app, and a pull request for a person starts with why.
- Report a problem with Kaido is now a button at the bottom right of every admin
  page, in place of the small link by the version number. On a phone it is an
  icon above the tabs, and still in words under More.
- A fix no longer stays open, and then fails after six hours, when its session
  has finished but is still reported as working: 10 minutes after the session's
  closing message, Kaido goes on with it. The same holds for pull requests the
  fixer works on. And a fix whose branch you merged by hand before Kaido opened
  a pull request now ends as merged, where it was started again.
- A question from the fixer now says in one sentence what you should do or
  answer, with why it cannot go on by itself right below. What it did and
  checked so far moved below your answer, labelled as background. Over MCP:
  `why` in `ask`. A question asked before this has no `why`.
- An issue can be filed as confidential, for example for a security finding:
  tick it under New request, File a report you received or Report a problem, or
  send `confidential` with `create_request`, `file_report` or
  `report_kaido_problem`. It is never copied to the repository or shown on the
  portal, and no other report joins it. Its fix is still pushed to the
  repository, where the pull request does not say what it is about. New
  migration. Before going back to an older version, turn off pushing issues to
  the repository: that version does not know confidential issues and would
  publish them.
- An issue that is there already can be made confidential, or no longer be, on
  its page under More or with `set_issue_confidential`, for up to 50 at once.
  All of the above then holds from that moment, a fix session at work is told,
  and the page and the answer say what had left Kaido before; nothing is deleted.
  `get_issue` has it as `confidentialLeft`. New migration.
- Confidential issues are kept closer: no failing test is pushed ahead of their
  fix and `reproduce_issue` is refused, sessions on their pull requests write
  neutral words too, the AI issue reviewer no longer closes one into an issue
  that is not confidential without a person, no news goes to their forge issue,
  and the app's webhook gets `title` as null for them.
- More of a confidential issue stays inside: its pull request no longer repeats
  why a person is needed, or says that it is one. That a fix is worked on is told
  to admins alone, also through the app's webhook, and the mail that it is fixed
  has no issue number for others. All pull requests now say "from reports" where
  they said "from public reports".
- A declined or asked permission shows the command also where the sessions server
  sends it as text, and says so where it is too long to show.
- An app can say that a report comes from an account your team trusts, with
  `reporterTrusted` in the intake API. It is then handled like a trusted
  requester's issue. Off until you allow it for an API key, in the browser, on
  the app's API keys page; the answer says whether it counted. New over MCP:
  `untrust_api_key`, and `trustedAt` and `trustedBy` in `list_api_keys`. New
  migration.
- An email address can be a trusted requester, under Settings > Trusted
  requesters or as `email` in `propose_trusted_requester`. What its owner sends
  through an app's portal and confirms with the mailed link is treated like a
  trusted GitHub issue. The confirm page now shows the report. In
  `list_trusted_requesters`, `githubId` and `login` can be null. New migration.
- Uptime Kuma can report outages through a webhook. A service that is down for 3
  minutes becomes an issue, several at once become one, and it closes by itself
  when the service is back. Set it up under Settings > Outages, or with
  `create_outage_key`; docs/uptime-kuma.md has the steps. New over MCP:
  `get_outage_settings`, `create_outage_key`, `revoke_outage_key`,
  `set_outage_monitor`. Intake numbers now count outages too. New migration.
- The fixer can file an issue for what stood in its way and is not its task: a
  fault or limit of Kaido, a permission or tool it lacks, a separate bug. The
  issue says so, links to the run and back, is reviewed first like any other,
  and a fix for it always needs your approval. The same problem again joins the
  open issue, and one run files at most three. Problems with Kaido itself go to
  the app you choose under Settings, Fixer; without one they stay on the run.
  So does what could carry something private to others, until you file it. Where
  a change would let the run go on, the run waits for that issue and goes on by
  itself once it is solved and live. Over MCP: `file_fixer_finding`,
  `get_kaido_problem_app`, `set_kaido_problem_app`, and `findings` and
  `waitingForIssue` on runs. New migration.
- Where the fixer waits for your answer, its question comes first, with the
  answers it offers as buttons, the one it would take marked, and what happens
  with each. You can still write another. Its technical note is folded below.
  You can answer on the page of the fix run too. A question asked before this
  shows as it did. Over MCP: `ask` on `get_issue`, `list_review_queue` and
  `get_fix_run`; `fixerNote` and `abandonNote` then hold only the note.
- Kaido may merge and close open pull requests by itself, by your rule for them.
  Off until you turn it on under Settings, Fixer. The fixer then judges each one:
  merge it, get it green and merge it, close it as out of date, or leave it for
  you, with one sentence why on its card. Forks, protected files, missing
  reviews, failing checks and what a fix run opened always stay with you. The
  default rule now covers Renovate, and an app can add to the rule. Over MCP:
  `mayMergeAndClose` and `app` for `update_pull_rule`. New migration.
- Kaido looks at each open pull request before you do and says under its title
  what it does and what it recommends: merge, fix first, close, or a step
  outside the code first. That is the button; the rest is in the menu and asks
  once. Failing checks, conflicts, database versions and what Renovate dropped
  need no model; the others are read by the AI issue reviewer's model, once for
  each new commit, which uses its credit from this version on. Nothing merges
  against "close" or "a step first" unless a person confirms it. Over MCP:
  `opinion` and `toFix` in `list_pull_requests`, `request_pull_opinion`,
  `fixFirst` for `merge_pull_request` and `anyway` for `close_pull_request`,
  which now refuses a close that goes against the opinion. New migration.
- Pull requests comes right after Issues, on a phone in the bar at the bottom,
  where Apps moved to More. Its badge counts the ones that need you to do or
  choose something, as `needsYou` in `list_pull_requests` says. Those that the
  fixer, checks or a merge you pressed still work on do not count.
- A public status page opens only with its private link, which whoever reported
  or follows the issue gets after sending and by mail; the webhook's `issue.url`
  has it too. Without it, the address answers as if there were no such issue,
  and following and "+1" are refused. Signed-in admins can open every one.
  Status links in mails sent before this stop working; the next mail has the new
  one.
- An app can be removed, at the bottom of its settings or with `remove_app` over
  MCP. One without issues or reports is deleted with its keys and its links to
  repositories; the repositories stay. Any other is archived: it leaves the
  lists and the portal, its keys stop working, and its issues stay readable.
  "Bring back" or `restore_app` undoes that. New migration.
- Where you wanted the work (a trusted request, a fix you chose or approved, or
  Merge pressed on a pull request), the fixer changes files under `.github`
  itself if the solution needs it, without asking first. On a pull request it
  adds the change to that same one. It never merges by itself: the card says
  which protected files changed and why, and waits for one press on Merge. For
  public reports nobody approved it still asks first. Protected `.env` files are
  now off limits always, also where a comment asks for a change. New over MCP:
  `protectedChange` and `fixer.asks` in `list_pull_requests`. New migration.
- An app can send a report again without it being stored twice: give each try
  the same `Idempotency-Key` header. docs/intake-api.md says what else a client
  should do. New migration.
- What admins and trusted requesters ask for is fixed however many fixes they
  had that day: the daily limit is gone, also "Fixes a day" under Trusted
  requesters and `dailyCap` over MCP.
- "Hide completed" on Fix runs and on Pull requests leaves only what is
  unfinished; the same button shows everything again. A fix whose pull request
  waits for you counts as unfinished, now also for `active` of `list_fix_runs`.
  New over MCP: `active` for `list_pull_runs`, `hideMerged` for
  `list_pull_requests`.
- Merge on a pull request is one press. The button says what it does: "Merge",
  "Fix, then merge", "Merge when green" or "Merge without checks". It holds
  until the pull request is merged or you cancel it: the fixer goes back to it
  when checks fail again or new conflicts appear, and each try knows what failed
  before. It comes back to you, with the reason and "Try again", when two tries
  in a row fail for the same reason or only you can put it right.
  Conflicts no longer need a second press. New migration.
- A merge you asked for stays asked for when Renovate or Dependabot rebases its
  own pull request. Kaido waits for the checks on the new commit and then
  merges. It still stops when the update is another one (a new title, more
  files), or when anybody else pushed or has a commit on it.
- The fixer can say that a pull request has no use any more. The card then shows
  why, with "Close pull request", also `close_pull_request` over MCP. Where the
  fixer is sure that nothing useful is left in it, Kaido closes it by itself,
  with the reason as a comment on it: "Closed: ...". Never one from a fork or
  from outside the team, one that changed since, or one you said to keep by
  pressing Merge or by opening it again. The branch stays. An update that
  Renovate gave up on but left open gets the button too, and no session. New
  migration.
- A green pull request that must not be merged as it is says so. One that moves
  a database image to another major version, such as Postgres 16 to 19, shows
  "Don't merge this yet" with the reason in place of Merge, as its checks only
  ever saw an empty database. It has "Close pull request" and, under "More",
  "Merge anyway", which asks once. It does not count as ready to merge, and
  neither a fix run nor `merge_pull_request` merges it without that. The fixer
  can say the same of any other step outside the code. A draft shows "On hold:
  it is a draft". New over MCP: `hold` in `list_pull_requests`, `acceptHold` for
  `merge_pull_request`. New migration.
- A merge no longer waits an hour for what Renovate says about its own commits
  (`renovate/stability-days`, `renovate/artifacts`) after the fixer added one.
  Merges that wait like this go through after the upgrade. Where Renovate still
  held the update back, you are told at once, and one press goes past it. The
  card names every check a merge waits for.
- Where a fix run merges its pull request by itself, the card says so and has no
  Merge. Merge on one that a fix run still works on waits for that run.
- Kaido no longer merges its own pull request once somebody else pushed to the
  branch, also when that was before a comment or while the session worked. A
  person merges it then.
- Checks that fail for a reason outside the code, such as no free machine or a
  service that was down, no longer come to you. The fixer runs the failed jobs
  again and waits. The run says for what, holds no place and goes on by itself.
  The same on a pull request: with Merge pressed, it merges once green.
  You are asked after 3 days, or when only you can put it right. “Retry” as an
  answer now means just that. New migration.
- Where Kaido merges once checks pass, failed checks go back to the fixer first,
  in its own session, with all that failed before. So do conflicts. A person
  gets the pull request when the same thing fails twice in a row, or at once
  when the fixer has nothing to change. A fixer that finds a cause that only you
  can put right asks you to do that step.
- A comment on an issue reaches the fixer also while its pull request is with a
  person and open. If only its checks or a conflict stood in the way, Kaido
  still merges it after that. Else a person does.
- Kaido no longer merges a fix whose issue was closed meanwhile.
- A fixer that stops with a question can recommend closing the issue, with a
  reason. "Close the issue" beside the question does it in one press, and
  "Cancel fix" is always there: it stops the fixer and leaves the issue open.
  Over MCP: `closeAdvice` on `get_issue`, `list_review_queue` and
  `get_fix_run`, then `close_issue` or `stop_fix_run`.
- Several fixes at once in one repository: "Fixes at once" in the fix setup, 1
  to 5, or `parallelFixes` over MCP. A new repository starts with 3; one you
  already have stays at 1 until you change it. Each fix sees what else is under
  way. One that depends on another waits for it, gives its place away and goes
  on by itself, without asking you. "Start now" on the run, or
  `start_waiting_fix_run`, ends the wait. A fix built on another one's open pull
  request opens its own once that one has merged. New migration.
- A fix session gets the repositories its issue needs, beside the one it fixes.
  The AI issue reviewer picks them, you see and change them where you decide
  the fix, and a fixer that needs another one asks for it: one tap gives it.
  Say under an app's Fix which repositories its fixes may read. New migration.
- When Claude's usage limit is reached, the fixer pauses instead of failing.
  Sessions that stopped on it go on by themselves after the reset, on the same
  branch, and the queue follows one by one. From 95% of the limit on no new
  session starts, so that running ones can finish. Overview, Fix runs and the
  issue say when it goes on, with a Try now button. You can also pause the queue
  by hand on Fix runs, or with `set_fixer_pause` over MCP. New migration.
- A new issue says what happens with it, in the list and on its page: "Being
  reviewed", or when its review starts. Where neither is so, "Review now"
  starts it. `list_issues` and `get_issue` have it as `review`. One issue
  cannot be sent to the reviewer twice at once. New migration.
- Report a problem with Kaido, by the version number: admins file it in their
  own install, under an app named Kaido that the first report makes. Connect
  your fork to it to have it fixed. Also `report_kaido_problem` over MCP.
- Pull requests say "Ready to merge" when they can be merged now, and otherwise
  what they wait for. Ready ones come first, also on the overview, and an
  issue and a fix run show their pull request. The words for checks are now
  running, passed and failed, and an update that Renovate holds back is on hold.
- Those pages update by themselves, and a finished check shows within seconds.
  An App you made earlier needs two more events ticked for that:
  docs/self-hosting.md, Forges.
- Merge on a pull request without checks merges at once when its last change is
  over two minutes old. Else the card says how long it waits, and then "Merged".
- Fix setup: after a save, the switch and the boxes went back to how the page
  had loaded them, and the next save turned fixing off again. A save also no
  longer clears required checks the form did not show, or puts back a setting
  that was changed elsewhere before the page was refreshed.
- `update_fix_setup` leaves every setting as it is that is left out, also the
  protected paths, the environment and the branch to merge into. Give an empty
  list or null to clear one.
- The issue reviewer is told in which repository an issue was filed, which is
  normally the one to fix.
- A fix in a repository without any checks goes to a person after 10 minutes and
  says so, instead of after an hour as "CI did not finish in time".
- The fixer may change protected files where the team or a trusted request asks
  for that change. The pull request still always waits for a person.
- When the fixer needs you, for example for a setting only you can change, its
  session waits. Your answer, or one tap on "I did it, go on", goes to that same
  session. Other fixes in the repository go on meanwhile. New migration.
- A comment on an issue whose fix has an open pull request reaches the fixer
  too. It can add commits to it, and Kaido checks them like the first ones.
- A fix run says it waits for your answer only while it does. Afterwards it
  reads "Answered" or "Ended", also for older runs.
- Main branches, beside Pull requests: what CI, releases and deploys last did on
  the main branch of every GitHub repository, failing first; the overview shows
  it only when something fails. A failure that lasts 10 minutes becomes one
  issue that waits for you with a Fix button, and closes by itself once it
  passes. Also `list_main_branches` over MCP. Your GitHub App needs no new
  permission; with the two events above ticked, a pass shows within a minute. New migration.
- When the fixer needs you, the issue says it is waiting for your answer and
  shows its whole question. Answer in the notes field and send it to fix.
- Only deleted data, revoked or rotated secrets and replies to watchers are
  marked destructive for agents.
- A comment box on every issue, outside the tabs. The AI issue reviewer and the
  fixer both read what you write there.
- Choosing fix takes notes on what to build or change. They go in the run's
  first task, before the report and the suggestion.
- The fixer works on open pull requests with failing checks or conflicts, in
  repositories with fixing on, by a rule you can edit. It runs with the
  scheduled review or from Pull requests, adds commits to the pull request's
  branch and never merges. On by default. New migration.
- A Merge button on each pull request. With failing checks or conflicts the
  fixer gets it green first, then it is merged; a green one is merged once its
  checks have had time to show. Also `merge_pull_request` over
  MCP.
- The fixer checks a report before it changes anything, finds the cause and
  chooses its own fix. The reviewer no longer calls a report valid or passes on
  a proposed fix. What the fixer asks is in the next run's task with your
  answer. "Not a bug" on a fix you chose comes back to you.
- Pull requests say what the fixer checked, what it did differently, what could
  break and what it did not check. New migration.
- The comments for the fixer on one issue can be 5000 characters in all, so
  that the longest trusted request still fits beside them.
- Red/green, per repository and off until ticked: a session writes a failing
  test before the fix, and you can require it. You can also reproduce any
  reviewed bug without fixing it. New migration.
- Instructions for the fixer, per repository, in every fix task. They may ask
  for one more branch and a pull request in another repository. New migration.
- A Pull requests screen, the open ones on the overview, and
  `list_pull_requests` over MCP. New migration.
- Comments for the fixer: a running session gets one at once, later fix runs
  have it in their task.
- The issue reviewer says what kind each issue is and gives bugs a severity, S1
  to S4. You can change both.
- A fixer may end without a change: already fixed, not a bug, or needs a
  person. New migration.
- Trusted requesters: what a listed GitHub account asks for in its own issue is
  always fixed, and merged where fixes are merged. Admins can file requests
  too, under Issues, New request. New migration; a new "admin" channel.
- Fix runs call the issue a Kaido issue number, so it is not read as a GitHub
  one. With no required checks named, a new push restarts the wait for checks.
  The intake API refuses reporter ids that start with "admin:".
  A comment that arrives before its issue is stored pulls the issue in. A late
  first look at passing checks is no longer reported as a CI timeout.
- The base: schema, sign-in, the admin shell, the MCP endpoint, the action
  registry and the deployment files.
- Intake API, portal, forge inlet and outlet, issue reviewer, fix runs,
  notifications, branding and the admin screens.
