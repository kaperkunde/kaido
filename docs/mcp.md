# MCP

Every admin action is a tool at `<KAIDO_URL>/mcp`. Sign in with OAuth, or send
an access token (Agents page) as a bearer token. OAuth needs https
outside localhost.

```bash
claude mcp add --transport http kaido https://support.example.org/mcp
```

Each tool takes an optional `organization` slug.

Triage decides what happens with an issue; the fixer then works on what gets a
fix. The names of the triage tools still say `review` (`run_reviewer`,
`review_issue`, `approve_review`), so that what you built on them keeps working.
`triage_pull_requests` is something else: it sorts open pull requests.

`state` in the answers about issues and pull requests says what one is at, why,
who has it and who acts next: `triage`, `needs_you`, `fixing`, `waiting`,
`on_hold` or `done`. It is what the screens show. `status` and the other older
fields stay beside it.

`<KAIDO_URL>/mcp/session` is another server, for the sessions that Kaido starts
([The fixer](self-hosting.md#the-fixer)).

To wire up an app from its own repository, ask your agent to call
`get_integration_instructions`, then `create_app`, `create_api_key` and
`send_test_report`.

## Tools

- **orgs:** `list_organizations`, `create_organization`, `update_organization`, `get_setup_progress`, `list_admins`, `invite_admin`, `revoke_admin_invite`, `remove_admin`, `list_admin_tokens`, `create_admin_token`, `revoke_admin_token`
- **apps:** `list_apps`, `get_app`, `create_app`, `update_app_settings`, `remove_app`, `restore_app`, `rotate_webhook_secret`, `send_test_webhook`, `list_api_keys`, `create_api_key`, `revoke_api_key`, `untrust_api_key`, `get_integration_instructions`
- **intake:** `list_reporters`, `get_reporter`, `block_reporter`, `unblock_reporter`, `clear_reporter_flag`, `get_embeddings_status`, `reembed_all`, `get_intake_stats`, `send_test_report`
- **issues and triage:** `list_issues`, `export_issues_csv`, `get_issue`, `get_report_log`, `list_review_queue`, `approve_review`, `set_verdict`, `close_issue`, `reopen_issue`, `set_issue_app`, `refile_fixer_issue`, `set_issue_confidential`, `add_note`, `add_fixer_comment`, `set_issue_triage`, `reply_to_watchers`, `add_watcher`, `run_reviewer`, `review_issue`, `get_rules`, `update_org_rules`, `update_app_rules`, `list_rule_changes`, `undo_rule_change`, `set_always_review_fixes`, `set_fix_findings`, `set_ask_first`, `get_review_schedule`, `update_review_schedule`, `set_review_on_arrival`, `set_next_review`, `list_review_runs`, `list_triage_sessions`, `get_overview`
- **chat and comments:** `chat`, `get_chat`, `add_comment`, `post_comment_again`, `move_issue`, `resume_issue`, `hold_pull_request`, `resume_pull_request`, `fix_pull_request`
- **pull requests:** `list_pull_requests`, `triage_pull_requests`, `decide_pull_requests`, `get_pull_rule`, `update_pull_rule`, `run_pull_fixer`, `list_pull_runs`, `get_pull_run`, `stop_pull_run`, `merge_pull_request`, `cancel_pull_merge`, `close_pull_request`, `request_pull_opinion`, `take_out_of_batch`, `stop_batch`
- **main branches:** `list_main_branches`
- **branches that sessions left:** `list_left_branches`, `open_branch_pull_request`, `leave_branch`
- **forge:** `list_forge_connections`, `connect_forge`, `disconnect_forge`, `list_repositories`, `list_available_repositories`, `add_repository`, `link_repository`, `unlink_repository`, `remove_repository`, `check_repository_access`, `check_github_app`, `check_workflow_permission`, `set_forge_sync`, `sync_forge_now`, `push_issue_to_forge`
- **fix:** `get_fix_setup`, `update_fix_setup`, `get_general_instructions`, `update_general_instructions`, `try_batching`, `list_fix_runs`, `get_fix_run`, `stop_fix_run`, `start_waiting_fix_run`, `go_on_without_permission`, `retry_fix_run`, `reproduce_issue`, `get_fixer_status`, `set_fixer_pause`, `update_fixer_provider`, `connect_fixer_provider`, `discard_fixer_proposal`, `set_fixer_choice`, `disconnect_fixer_provider`, `file_fixer_finding`, `list_unfiled_changes`, `drop_fixer_finding`, `get_kaido_problem_app`, `set_kaido_problem_app`. `connect_fixer_provider` needs a person's yes in the browser, where they give the token. Signing in to a provider, allowing one private work or use without a limit, and having it make an environment that reaches Kaido, is done there too: there is no tool for it.
- **trust:** `list_trusted_requesters`, `propose_trusted_requester`, `remove_trusted_requester`, `create_request`, `file_report` (somebody else's words, so not trusted), `report_kaido_problem` (into the install's own Kaido app, whatever `organization` says)
- **repositories to read:** `list_read_repositories`, `set_read_repository`, `remove_read_repository`, `describe_repository`
- **what a fixer asks for:** `list_access_requests`, `decline_access`. Allowing it a repository or a tool while it works is done by a person in the browser: there is no tool for it.
- **outages:** `get_outage_settings`, `create_outage_key`, `revoke_outage_key`, `set_outage_monitor` (see [Outages from Uptime Kuma](uptime-kuma.md))
- **AI model:** `get_model_usage`
- **your notifications:** `get_notification_settings`, `update_notification_settings`. They are about the mail of the person who is signed in, and change nobody else's.
- **connected PCP:** `get_pcp`, `connect_pcp`, `discard_pcp_proposal`, `disconnect_pcp`, `list_tool_calls`, `decline_tool_call`, `get_fixer_tools`, `propose_fixer_tools`, `restrict_fixer_tools`. `connect_pcp` and `propose_fixer_tools` need a person's yes in the browser ([below](#a-pcp-and-its-tools)). Allowing a single call is done there too: there is no tool for it. All but the first three are listed only while an organization has one connected, or has lost the connection.
- **branding:** `get_branding`, `update_branding`, `upload_logo`, `remove_logo`, `reset_branding`

Repositories belong to the organization: `add_repository` adds one, with fixing
on where it can work (`fixing` in the answer), and
`link_repository` or `unlink_repository` say which apps use it. `set_forge_sync`
and `update_fix_setup` act on the repository, for all of its apps. When several
apps use it, its new issues and failing main branches go to the one linked
first; `set_issue_app` moves one to another of them. What the
fixer filed under the wrong app never moves: `refile_fixer_issue` files words a
person checked as a new issue of the right app.

`list_left_branches` names the branches that a coding session pushed
(`claude/…`, `codex/…` or `work`) and that never got a pull request.
`open_branch_pull_request` opens one, and `leave_branch` takes the branch off
the list until somebody pushes to it again. Kaido deletes none of them.

`list_main_branches` says which workflow fails on a main branch, since when and
on which issue. Kaido fixes one by itself half an hour after it broke, unless
somebody seems to be on it or the app has every fix approved
(`set_always_review_fixes`). Where it asks, call `set_verdict` with `fix` on
that issue.
`fix: next_run` means that its issue was closed as fixed after this failure and
the workflow has not finished a run since: nothing is to do, and nothing is
proven yet. `failing` leaves those out, and those a person closed for another
reason; `settled` counts them.

`whyYou` in `get_issue`, `list_review_queue` and `list_pull_requests` says why a
person is asked and Kaido does not go on by itself, with the setting that has
them asked and its address where one does. Tell the person with the question.

`get_issue` gives its lists of repositories only when `repos` names them, as they
can be longer than the issue: `moveRepos` (where `move_issue` can take it),
`fixRepos` (where a fix can be made) and `readRepos` (what a fix may also read).

`leftOut` in `list_pull_requests`, `list_issues` and `list_fix_runs` names what
belongs in the list but could not be given, and why. It is empty unless
something is wrong in Kaido.

In production, a key or a text length that a tool's output schema does not allow
does not fail its answer: the key is dropped, the text cut, and the log says
where. Tests and `next dev` refuse such an answer.

To file an issue, bug report or feature request of your own, agents use
`create_request` instead of creating it in the repository. It always gets an
issue of its own, flagged when it may be a duplicate. It reaches the repository
after triage, when the app pushes every issue, or with
`push_issue_to_forge`.

`create_request`, `file_report` and `report_kaido_problem` take `confidential`,
for a security finding. Such an issue stays in Kaido: it is never copied to the
repository or shown on the portal, and no other report joins it. Its fix is
still pushed to the repository, without saying why, and `reproduce_issue` is
refused for it. `set_issue_confidential` changes it later, for up to 50 issues
at once: its answer says for each what had left Kaido already (`left`), which
Kaido does not delete. Taking it off lets the text get out, so ask the person
first. `confidential` in
`list_issues` and `get_issue` says which ones are.

## Chat, comments and holds

`chat` takes what a person says about an issue (`number`) or pull request
(`pull`) and gives it to whoever has it: triage, or the fixer once it has begun.
It can also move it, as the buttons do. It merges nothing: `button` then says
what is left to press or call. The fixer answers later, in `get_chat`. Send it
only what the person wrote.

`add_comment` starts nothing unless `send` is set. Where the issue has a copy on
GitHub or Forgejo, or on a pull request, it is posted there too. `add_note` and
`add_fixer_comment` stay in Kaido. `notSent` in the answer says why nobody goes
on with it now: the comment is there all the same, so do not add it again. What
the forge did not take after several tries is in `notPosted` of `get_chat`, and
`post_comment_again` tries once more. Where the comment repeats a few words from
a private report and anyone could read it, nothing is saved yet and the answer is
a warning: show it to the person, and call again with `repeats`, `post` or
`keep`, as they choose.

Choose a repository from `get_issue.moveRepos` (call `get_issue` with
`repos: ["moveRepos"]`) and pass its `id` as `repoId` with the issue `number` to
`move_issue`. Entries with `fixingEnabled: false`
cannot take a fix until fixing is on there (`update_fix_setup`). An open pull request blocks a move. Otherwise the previous
run ends, even when waiting for an answer. The new fix keeps the same issue
when its app uses the repository. When changing apps, reports and watchers
belonging to the original app stay there and the issue waits for a separate
fix in the destination app.

When fixing is off at a handover destination, only after the person agrees,
pass the suggested repository ID as `enableRepoId` and the current
`recommendation` to `approve_review`. For a separate change, pass the
finding's `enableRepoId` with `findingId` to `file_fixer_finding` after the
person has checked the text and agreed to enable fixing.

A merged fix can still need a change in another repository that Kaido did not
file. `list_review_queue` then has it as `unfiled`, with the whole text, where it
goes and why a person is asked. `file_fixer_finding` files it and closes the
issue. `set_verdict` or `close_issue` closes without it, and it is dropped;
`approve_review` refuses, as it would do that unsaid. `list_unfiled_changes` has
those whose issue was closed before anybody chose: file each, or drop it with
`drop_fixer_finding`.

Where only a person can do what a merged fix leaves, `list_review_queue` has the
steps as `byHand`. Show them. `approve_review` says that they are done and closes
the issue, so only after the person said so; `set_verdict` with `hold` leaves it.

`move_issue`, and `approve_review` where the suggestion is a move, answer with a
warning when the issue comes from private work and the repository may be public.
Tell the person, and call again with `acceptPublic` once they said yes. The fix
there ends in a pull request that a person merges.

`set_verdict` with `hold` puts an issue on hold until `resume_issue`. With
`waitsFor` it waits for that issue instead, with `waitsForPull` for that pull
request of any GitHub repository in Kaido, and goes on by itself. Triage cannot
run on an issue that the fixer has: `review_issue` refuses it, and
`set_verdict` with `fix` goes on with the run that is there.

## Destructive tools

A tool's `destructiveHint` is set only when its effect cannot be got back: data
deleted, a secret or token revoked or rotated, or a message a person asked to
send. These are `add_comment`, `disconnect_fixer_provider`, `disconnect_pcp`, `post_comment_again`, `remove_admin`, `remove_app`
(only one without issues or reports is deleted), `remove_logo`, `remove_repository` (its fix
runs go with it), `reply_to_watchers`, `reset_branding` (the logo goes),
`revoke_admin_invite`, `revoke_admin_token`, `revoke_api_key`, `revoke_outage_key`
and `rotate_webhook_secret`.

Verdicts, fixes, closing an issue and changing settings can be undone or done
again, so they are not marked. A verdict can still notify watchers.

## What a fix may read

A fix may carry `reads`: repositories its session gets beside the one it fixes.
`get_issue` and `list_review_queue` show the suggested ones, those a fixer asks
for (`asks`) and all on offer (`readRepos`, in `get_issue` only when `repos`
names it). `approve_review` takes `reads` to replace the suggested ones, `set_verdict` takes them in the decision.
`list_access_requests` shows what fixers ask for while they work.
`set_read_repository` says what an app's fixes may read and what it holds.
Without `app` it goes on the organization's list: every fix and pull request
session may read those, so no decision has to name them. Each linked repository
also has a description that triage and fix sessions see: the one at GitHub,
unless `describe_repository` gives another.

## Another session provider

1. `connect_fixer_provider` with the server's MCP address, as the machine Kaido
   runs on reaches it. Never send the token: there is no place for it.
2. An admin opens `approvalUrl`, signing in first if need be, checks the address,
   gives the token there and connects it. Until then Kaido sends nothing to a new
   address.
3. `get_fixer_status` lists it under `providers`, by its `url`. If it could not be
   connected, it stays under `proposals` with `problem`: `unreachable` (no way
   there from Kaido's machine), `token_refused` or `not_a_provider`. In neither,
   the admin declined.
4. It is off, unless the admin turned it on while connecting it:
   `update_fixer_provider` with `enabled` turns it on.

`cutOff` names the environments of a provider whose sessions do not get through to
Kaido, and the `host` to allow there, with POST. That is done at the provider. Then
`update_fixer_provider` with `tryKey` lets the next session try. Where
`environmentOffer` is set, the provider can make an environment that allows that
host: an admin approves it under Settings > Fixer, and there is no tool for it.

An address that is connected and answers needs nothing (`state` `connected`). For
one that no longer answers, the same steps replace its token and keep its
settings. Nothing private and no use without a limit is allowed by connecting.

## A PCP and its tools

1. `connect_pcp` with the PCP's address. An admin opens `approvalUrl`, signing in
   first if need be, sees the address and what fixers get from it, says yes, and
   signs in at the PCP. Until then Kaido sends nothing there.
2. `get_pcp` says `connected`, or has the request under `waiting`. With neither,
   the admin said no.
3. `propose_fixer_tools` with one or more apps, each with the tools that may run
   without asking (`server/tool`). Fixers of every app may ask for tools once a PCP
   is connected, so an app with no tools is only for one where somebody turned that
   off (`enabled` in `get_fixer_tools`). The admin says yes to all of it at once, on the page of its `approvalUrl`.
   Removing one of the apps with `remove_app` ends the request.
4. `get_fixer_tools` says for each app what it has now, and what still waits.

Asking for the same again gives the same link. `discard_pcp_proposal` takes a
request back. A tool that can delete or overwrite cannot be asked for: it asks at
each call. If a tool changed between asking and the yes, nothing is given: ask again.

## The GitHub App's setup

`check_github_app` compares the App's events and permissions with what Kaido needs.
`missing` says what each costs, and `page` is where the App's owner adds it on
GitHub, as Kaido cannot. Each account that has the App then accepts a new
permission; `check_repository_access` says whether that is done.

## Scheduled pull-fixer capacity

`get_pull_rule` reports `scheduledRunsPerDay`, `scheduledRunsUsed`,
`capReached`, and `nextScheduledSlotAt` (when full).
`update_pull_rule` accepts the optional organization-scoped
`scheduledRunsPerDay` integer, 1–1000 (default 10). It affects only automatic
runs started in the last 24 hours, not manual runs or per-PR retry limits.
At most half of them go to conflicts.
A lowered limit can remain full until enough older runs leave the rolling
window. Higher limits may use more fixer capacity.

## Many pull requests at once

1. `triage_pull_requests` sorts the open ones by repository and target branch.
   `decision` needs a look of its own, `routine` only a yes to what Kaido
   recommends, `at_work` goes on by itself (also a merge that was asked for),
   and `waiting` asks nothing of anybody. `notAutomatic` says why the team's rule
   did not deal with one, `automation` how much of its daily limit is used and
   when it may start the next run.
2. `decide_pull_requests` with the ones the person chose, 25 at most, each with
   the action, head commit and target branch they saw. It only looks unless
   `dryRun` is false. One with `acceptIssue` (its issue is confidential, or was
   closed for another reason than being fixed) is asked about by itself, and
   its choice sends that reason back.

Each is merged, fixed or closed as with the tools for a single one, and gets its
own answer. One that changed, touches protected files or needs a confirmation is
refused, and the others go on. Without batching each merge counts on its own
checks, which did not see the others.

## Testing merges together

With slow tests and few machines, a repository can test the pull requests that
are ready as one batch, and split it only when it fails. To turn it on:

1. `update_fix_setup` with `slowChecks`: the names of the slow checks.
2. A person adds the lines in `batchWorkflow` (`get_fix_setup`) to the workflow.
   The slow jobs then run on `kaido-batch/**` only, so a pull request that is
   merged outside Kaido goes without them. Workflows with required checks have to
   run on `kaido-batch/**` too: without those no batch lands.
3. `try_batching`, until `batchReady` is true. `batchTrial` says how it went.
4. `update_fix_setup` with `batching`, and `batchMax` for the largest batch.

Kaido has to be allowed to push to the target branch: a batch lands as the very
commit that was tested. `batch` in `list_pull_requests` says what is in it.
`take_out_of_batch` and `stop_batch` take merges back; `merge_pull_request`
asks for them again. To turn batching off for good, take the lines out of the
workflow and empty `slowChecks` too: a slow check that is skipped never counts
as passed.

## How long checks may take

`checkMinutes` (`update_fix_setup`, 60 at first) is how long one check may run
before a person gets the change. Each has its own time, from its start; waiting
for a free machine does not count. `suggest_check_limit` proposes a limit: twice
what the slowest of the last checks took, 60 at least.

## How a fix lands

A repository's `strategy` is what happens to its fixes. With
`rulesChooseDelivery` on (`update_fix_setup`; needs a `targetBranch` to offer a
merge, never for `branch_only`), a fix verdict may carry `delivery`: `pr` or
`merge_dev`. Triage sets it only when your rules say how that
kind of issue lands. `get_issue` and `list_review_queue` show it in the
suggestion and in `fixRepos` (in `get_issue` only when `repos` names it);
`approve_review` and `set_verdict` take it, and answer how the queued fix lands. A `merge_dev` that the repository no longer
allows falls back to its strategy. A `pr` stays a `pr`.

When approving a fix, offer both choices where `fixRepos.delivery` is present.
This includes repositories that normally merge even when triage cannot choose.
Pass `delivery: "merge_dev"` to merge after checks pass or `delivery: "pr"`
to leave the merge for review. Omitting it keeps the suggestion.

Every change to the rules, the instructions for the fixer (general and of a
repository) and the pull request rule is kept: `list_rule_changes` says who made
it, when, through which agent, and gives the text before and after.
`undo_rule_change` puts the text from before one back.

Rules for "bugs go to dev, useful features arrive as a pull request":

```text
Bugs: fix them and merge into dev.
Feature requests that look useful: build them straight away, always as a pull
request. Do not ask me first.
```
