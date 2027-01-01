# Self-hosting

One container (Next.js, scheduled work included) and one Postgres with
pgvector. Migrations run each time the container starts; a failed one stops the
start. `GET /api/health` checks the database, the migrations and `vector`, and
the image uses it as its healthcheck.

## Run it

- **Compose:** `docker-compose.yaml` (see the README). It listens on
  `127.0.0.1:3000`; put a TLS proxy in front.
- **The image:** `ghcr.io/kaperkunde/kaido:main`, linux/amd64, built by GitHub
  Actions from each commit on `main` that passes its checks. `sha-<commit>`
  stays at one build. Expose port 3000 and give it a `pgvector/pgvector:pg17`
  database in `DATABASE_URL`. A platform that only deploys Dockerfiles can use
  `deploy/published.Dockerfile`; deploy after the image is published, with the
  build cache off, or an older `main` on the server can go live again. A fork can
  have this [done by itself](#deploy-each-new-image-by-itself).
- **Coolify, or any platform that builds a Dockerfile:** build
  `deploy/Dockerfile` with the repository root as context, expose port 3000 and
  give it a `pgvector/pgvector:pg17` database in `DATABASE_URL`.
  `docker-compose.coolify.yml` is the whole stack as one resource.

## Settings

Every value is read as the container starts. Empty counts as unset.

| Variable                                                               | Needed            | What it is                                                                   |
| ---------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------- |
| `DATABASE_URL`                                                         | yes               | Postgres with pgvector. Compose sets it                                      |
| `POSTGRES_PASSWORD`                                                    | compose           | The bundled database's password                                              |
| `KAIDO_URL`                                                            | yes               | The public address. https outside localhost                                  |
| `KAIDO_AUTH_SECRET`                                                    | yes               | 32+ random characters, signs sessions and links                              |
| `KAIDO_SECRET_KEY`                                                     | yes               | Base64 of 32 random bytes, encrypts stored secrets. **Losing it loses them** |
| `KAIDO_SETUP_TOKEN`                                                    | no                | Guards `/setup`. Unset: one is printed at start                              |
| `KAIDO_TRUSTED_PROXY_HOPS`                                             | no                | Proxies in front, for the caller's address. Default 1                        |
| `KAIDO_MAIL_HOST`, `_PORT`, `_USER`, `_PASSWORD`, `_FROM`, `_REPLY_TO` | for mail          | SMTP. Unset: `localhost:1025`                                                |
| `KAIDO_LLM_PROVIDER`                                                   | for triage        | `anthropic` or `openai-compatible`                                           |
| `KAIDO_LLM_BASE_URL`                                                   | openai-compatible | The API's `/v1` address                                                      |
| `KAIDO_LLM_API_KEY`, `KAIDO_LLM_MODEL`                                 | for triage        | Key and model (a comma-separated list gives fallbacks)                       |
| `KAIDO_LLM_HEADERS`                                                    | no                | JSON object of extra request headers                                         |
| `KAIDO_EMBEDDINGS_PROVIDER`                                            | no                | `openai-compatible` (default), or `fake` for development                     |
| `KAIDO_EMBEDDINGS_BASE_URL`                                            | no                | Default `https://api.openai.com/v1`. http only on a local network            |
| `KAIDO_EMBEDDINGS_API_KEY`                                             | for duplicates    | Its key                                                                      |
| `KAIDO_EMBEDDINGS_MODEL`                                               | no                | Default `text-embedding-3-small`                                             |
| `KAIDO_EMBEDDINGS_DIMENSIONS`                                          | no                | Default and maximum 1024                                                     |
| `KAIDO_EMBEDDINGS_HEADERS`                                             | no                | JSON object of extra request headers                                         |
| `KAIDO_EMBEDDINGS_RPM`                                                 | no                | Requests per minute                                                          |
| `KAIDO_LEGAL`                                                          | no                | Leave at `links` (default). See [Terms and privacy](#terms-and-privacy)      |
| `KAIDO_LEGAL_DOCS_VERSION`                                             | no                | Kaperkunde's own install only                                                |
| `KAIDO_FIXER_MCP_URL`, `KAIDO_FIXER_MCP_TOKEN`                         | for fixes         | The fixer and its bearer token                                               |
| `KAIDO_SCHEDULER`                                                      | no                | `off` stops scheduled work                                                   |

## Terms and privacy

Kaido comes with no legal text. You run your install, so its terms and privacy
notice are yours to write: publish them on your own site and add their two URLs
under Settings > Branding. Say who you are, what a report holds, how long you
keep it, and which services receive it
([What leaves your server](#what-leaves-your-server)).

[Kaperkunde's own documents](https://github.com/kaperkunde/legal) are public,
so you can see what such a notice covers. They are an example only: not under
Kaido's MIT license, not licensed for reuse, and they name Kaperkunde and its
services, not yours. Leave `KAIDO_LEGAL` at `links`; `kaperkunde` is for
Kaperkunde's own install.

## Mail to admins

Each admin gets a daily summary by mail: what needs them and since when, how many
issues are open, and what came in, failed, was merged and was completed since the
last one, each with its link. It comes at 08:00 in the time zone of the triage
schedule, and not on a day without anything to tell.
Settings > Notifications changes the time or turns it off, and turns on a mail
for each kind of event as it happens, such as a new issue, a question for you or
a merged pull request. Those are all off at first. Everybody chooses for
themselves, for all organizations.

It goes through the same mail server as sign-in links (`KAIDO_MAIL_*`), so
without one nothing arrives; Settings > Notifications says when a mail could not
be sent. Titles of confidential issues are left out. That the AI model has
stopped is always mailed.

## Kaido on your home screen

On an iPhone or iPad, sign in, open the overview in Safari and choose Share >
Add to Home Screen. Kaido then opens like an app, without Safari's bars. It has a
sign-in of its own, so sign in there once more, with your password: the link in a
sign-in mail opens in Safari instead. Other phones and desktop browsers can
install it the same way. It needs a connection.

## Models and embeddings

When the model cannot be asked, Issues says why, and each admin gets one mail.
Kaido looks again once an hour and goes on by itself. Settings > AI model shows
what the model was used for this month.

A report with the same text as one the app already has is merged without any
model. Finding reports that only say the same thing takes embeddings: the
endpoint's `/embeddings`, as OpenAI answers it. While it is off or down, reports
are stored and marked for embedding.

The default is OpenAI's `text-embedding-3-small` at 1024 dimensions. A metered
gateway that wants its own header works the same way:

```bash
KAIDO_EMBEDDINGS_BASE_URL=https://gateway.example/v1
KAIDO_EMBEDDINGS_API_KEY=...
KAIDO_EMBEDDINGS_HEADERS={"x-gateway-account":"support"}
```

After an outage, or after changing model or dimensions, re-embed (MCP tool
`reembed_all`, until `remaining` is 0). It gives stored reports their vectors;
it does not merge issues that already exist.

## Forges

- **GitHub:** Kaido creates a GitHub App for your install (connect a repository
  in the wizard or an app's repositories tab). There are no token settings. The
  App's webhook needs `KAIDO_URL` to be reachable from GitHub; without it,
  issues are polled. An App made before Kaido asked for check and push events
  shows a finished check after a minute or so, and sees after five what reached
  the main branch outside Kaido. For seconds, open the App's settings on GitHub,
  Permissions & events, and tick **Check suite**, **Status** and **Push**. The
  Repositories page says when the App lacks something, with a link to that page.
- **GitHub, pull requests that change workflows:** GitHub lets an App merge those
  only with the **Workflows** permission. A new App asks for it. An App made
  before needs two steps by hand, the first by its owner, the second by an owner
  of each account that has it installed:
  1. On GitHub, open the App's settings, Permissions & events, Repository
     permissions. Set **Workflows** to **Read and write** and save.
  2. Open the account's settings, Applications (an organization: GitHub Apps),
     the App, and accept the new permission.

  A pull request that needs it shows both steps with links. Merges that wait for
  it then go on by themselves. Without it everything else works; "Check access"
  on a repository names it. Kaido uses it only to merge what a person pressed
  Merge for or that the AI finds fine (below), and to add the fixer's commits to that pull request. For each it
  asks for a token for that one repository; every other token is without it. To
  merge workflow changes on GitHub instead, turn off **Kaido may merge workflow
  changes after a person presses Merge** in the repository's fix setup.

  **Let the AI judge workflow changes**, there too, is on for repositories you
  add. The AI model reads what a workflow change does. One it finds fine merges
  like any other once its checks pass: in a fix that a person wanted, and in a
  pull request that Kaido may merge by your team's rule. One it finds harmful or
  suspicious asks you, with the reason, and so does whatever could not be judged:
  no model or no answer, a change that is too large, or a workflow that programs
  can read differently. A model can be wrong, and a merged workflow runs with the
  repository's secrets. Turned off, every workflow change waits for a person.

  With this on, the AI also judges a fix to a script that a workflow runs to
  publish, deploy or use secrets. Kaido finds scripts that a step names, also
  through the root `package.json`, and what those run in turn, up to four files
  deep. It reads shell, JavaScript and TypeScript, Makefiles, the `RUN` lines of a
  Dockerfile and the repository's own actions. Where it cannot follow a script,
  such as one in Python or a name that is put together, every changed file that
  could be run is judged if that step can publish, deploy or use secrets, or if
  the file looks as if it does. The scripts of other `package.json` files are not
  followed. Where only a command in a shell script is not known, source files that
  other code loads do not count, nor do tests. Neither does what the tests load in
  a pull request's own checks without secrets, and text and pictures never do.

- **Forgejo:** a base URL and an access token. Issues, comments and webhooks
  work; fixing is GitHub only.

## The fixer

The fixer is a sessions server that you run yourself: an MCP server over HTTP
with the tools of the
[Agent Sessions](https://www.npmjs.com/package/@kaperkunde/agent-sessions)
protocol. Kaido ships none. Give Kaido its address and bearer token, then restart
Kaido:

```bash
KAIDO_FIXER_MCP_URL=...     # for example http://sessions:8080/mcp
KAIDO_FIXER_MCP_TOKEN=...   # openssl rand -hex 24
```

Kaido asks the server what it can do. Where it has its own sign-in, sign in under
Settings > Fixer. One that counts tokens stops new sessions at a budget set there.

### Several session providers

Connect more of them under Settings > Fixer, with the address and token of each
server, for example one for OpenAI or a self-hosted OpenCode. A server in your own
network is fine; a link-local address (`169.254.x.x`) is refused. With more than one
you choose how a new run gets its provider:

- **Automatic:** the one with the most usage left that suits the run: a plan
  before a budget, and one that shows no limit last. A run that reads other
  repositories goes to one that can clone them.
- **My order:** the first one until it reaches its maximum, then the next. Once
  its usage resets, new runs go back to it. The maximum is set for each provider,
  in percent of its usage limit: 90 unless you change it. Once all are at theirs,
  runs wait. A plan that goes on for extra money does so only with 100. One that
  shows no usage has no maximum.

One that does not start a session is passed over for the next. A session stays
at its provider: one that stopped on the limit or waited for an answer goes on
there. Each run shows its provider, the model where that is known, and why.

A provider you connect gets no private repositories and no confidential issues
until you allow it, and one that does not show how much usage is left gets no
work until you say that it may be used without a limit: it can then cost any
amount. Connecting one, signing in to it and allowing it these is done in the browser,
not over MCP alone. An agent can ask to connect an address (`connect_fixer_provider`)
and gives you a link: that page asks for the token and connects it at once, or
discards the request. One connected that way is off until you turn it on, there or
later. The request waits under Settings > Fixer too.
A provider's environment for a repository is set in that app's fix setup.
How long a fix's task may be is up to the provider too: Kaido asks it
(`limits.task_chars` in `provider_info`) and assumes 20,000 characters where it
does not say.

Kaido merges by itself only commits that it knows to be from a Claude Code
session. What another provider pushes becomes a pull request that a person
merges.

A session that needs you sends its question to `POST /api/v1/ask` of your Kaido,
which checks it at once. For that, `KAIDO_URL` has to be https and reachable from
the cloud environment the session runs in: with limited network access there, add
Kaido's host to the allowed domains, also for `POST`. In Codex cloud that is in
ChatGPT under Settings > Codex Cloud > Environments: choose Edit in the
environment's … menu, add the host under Network access > Additional allowed
domains, and choose Republish. In an older environment it is the agent internet
access at `chatgpt.com/codex/settings/environments`, off by default: turn it on,
add the domain, and do not limit the methods to `GET`, `HEAD` and `OPTIONS`. If the
default environment has no such setting, make one of your own and enter it in the
repository's fix setup; the sessions server may have to know it too.

Some session providers can make such an environment for you. Where one says so
(the capability `environments.create`), Settings > Fixer offers it: it shows Kaido's
host, the only one added to those the provider always allows, and the repositories
whose sessions then start there. Nothing is made until an admin approves it. An
environment you chose yourself is replaced only if its sessions do not reach Kaido,
and what is set up in it is not copied. To go back, empty the field in the
repository's fix setup; the environment itself is deleted at the provider.

To see screenshots that a GitHub Actions job kept, a session downloads them from
GitHub's API. In a Claude cloud session that needs no setting. Elsewhere, where
network access is limited, GitHub's redirect to its storage
(`*.blob.core.windows.net`) may be blocked. Other Azure customers use addresses
under that name too, so allow it only if you accept that.

If Kaido cannot be reached, a session puts its question in its last message
instead. A fix asks for the rest in its messages too: logs, other issues,
repositories, and the tools of a connected PCP. It ends its turn, Kaido answers, and
it goes on, at most 30 times for a run. That needs no setup, but each answer takes a
minute or more. The run's timeline says that it works this way. Once two sessions in
a row at the same environment did not get their key, Settings > Fixer says so, and
the next ones start that way. Kaido tries again once a day, or when you press
**I allowed it, try again**. Each session has a key of
its own that works only for its run and ends with it. The key is not in the
session's conversation: the task has a code that works once, and the session gets
the key for it from `POST /api/v1/key` and keeps it in a file.

Sessions can also end through tools with a schema instead of a message in an
exact form, so that Kaido tells them at once what is wrong. Commit this as
`.mcp.json` in the root of each repository that Kaido fixes, with your own address:

```json
{
  "mcpServers": {
    "kaido-session": {
      "type": "http",
      "url": "https://support.example.org/mcp/session"
    }
  }
}
```

It holds no secret: each session gets a code of its own for each call. Everybody who
opens the repository in Claude Code is offered that server too, and it is of no use
to them. A session that has several repositories does not load the file. Kaido
reads the file on the branch a session starts from, and names the tools to it only
where the address is there, written out as above. Without these tools, sessions end
in words as before, and read the longer rules for their work at
`/api/v1/docs/<topic>` of your Kaido.

A session can also stop because Claude's safety check wants a person to allow a
command. Kaido never allows one. It declines it and the session goes on without;
if the same kind comes back a third time, the run asks you. To allow the command,
open the session from that card and answer there. This needs a sessions server
with the tool `answer_permission`; without it, the run asks you after a few minutes.

### Triage by sessions

Triage asks the AI model over its API, which costs money for each issue. It can use
your session providers instead: under Rules > Edit schedule, set **Done by** to **Sessions, as the fixer uses**. Each issue
then waits in the same queue as the fixes, takes one of the repository's places and
goes to whichever provider comes up for a new run. The verdict follows the same rules
and approvals.

- **Who gets a session:** only issues in which nobody but admins, trusted requesters
  and accounts your apps vouch for has a word, as a session can write to a repository.
  The AI model judges all others over its API, where it can change nothing. If no model
  is set up, those wait for you: decide yourself, or set one up (`KAIDO_LLM_*`). That
  holds whatever you chose for **Ask before fixing reports from people who aren't
  trusted**. A session is told of other people's issues by number and status only.
- It is slower: an issue waits for a free place, and a session takes minutes.
- With `KAIDO_URL` on https, a session starts with a short task and looks the rest up at
  `/api/v1/triage/<topic>` of your Kaido, such as what other repositories hold and your
  instructions for the fixer. It gets a token for that, which only reads and ends with the
  session. The session's environment has to let it reach your Kaido; if it cannot, it
  judges without them.
- It needs a session provider and a repository on GitHub. While any repository of the
  organization is private, only providers that may have private work take part.
- The model is also still used for other things, such as opinions on pull requests, if you
  have set one up.

### When a fixer needs more

Triage picks the repositories a fix reads before it starts, and the issue says
which. A fixer that finds it needs another one asks through `POST /api/v1/access`
of your Kaido, and works on meanwhile. One on the app's list, or linked to the
app, it gets at once if everybody behind the issue is trusted, unless it is
private and the fix may be public. A public one it may clone without asking, and
if it asks for one that Kaido's GitHub App sees, it gets that the same way. For
the rest the issue asks you, with one
card for all that the fix waits for. The fixer clones what you allow. If it
cannot, it goes on in a new session that has it.

This needs what its questions need (above): `KAIDO_URL` on https, within reach of
the sessions. Without, the fixer asks in its messages (above).

### What a fixer reads of Kaido

A fixer at work can look up other issues of its organization, the triage rules
and how the sessions at its provider stand, through `POST /api/v1/read` of your
Kaido. There is nothing to set up or allow, and it needs no PCP. It reads only,
with the key of its own run. Confidential issues stay out, except the one it works
on, and so do the names and addresses of reporters. Where others may read the
repository and somebody you do not trust reported the issue, it gets only the title
and the public summary of other issues.

If you allowed `kaido/get_issue`, `kaido/list_issues` or `kaido/get_rules` of your PCP
for an app before, you can take them off its list.

### Tools from your PCP

A fix sometimes needs something the repositories do not have, such as an entry in
an error tracker. If you run a [PCP](https://github.com/kaperkunde/pcp), connect it
under Settings > PCP: you sign in there and choose which servers Kaido may reach.
From then on the fixers of every app may ask for its tools. You can turn that off
for an app, on its Fix setup page. All of it is optional: without a PCP, Kaido
works in full and names it nowhere else. An agent can ask over MCP to connect one
(`connect_pcp`) and to allow tools for apps (`propose_fixer_tools`), and gives you
a link: you say yes there, once for all the apps and tools it lists.

- A fixer starts with no tool allowed. Each call it asks for waits on the issue,
  with the tool, the arguments and the reason. Allow it once, always for this app,
  or say no; the fixer goes on with your answer.
- Before it leaves you a step, such as a setting on a service, a fixer looks for a
  tool that does it and asks for that.
- Triage may look at which tools there are, but can call none. It names those a
  fix will need, and a fixer can ask for one ahead too. Those not on the app's
  list you can allow for that one fix, with any arguments, on the same card as
  repositories.
- "Always" covers any arguments and every fix of the app, until the tool does or
  takes something else or you connect again. Tools that can delete or overwrite
  ask each time, and so does every call where an anonymous report is behind the
  fix.
- Your PCP decides too. If it asks about the tool as well, the card links to it.
  To be asked only in Kaido, set the tool to allowed for Kaido's token there.
- The fixer never gets the token. But what a tool answers goes to its session,
  which works on what others report and may push to a public repository. Allow
  only what may be read there.
- To end it, disconnect under Settings > PCP. If you delete the token in PCP
  instead, Kaido says that the connection is lost until you disconnect here too.

`KAIDO_URL` has to be https for the sign-in at PCP. Sessions that do not reach it use
the tools through their messages (above).

### Repositories you add

Fixing is on for a GitHub repository from the moment you add it, if the GitHub
App has the permissions for it. Each fix is a pull request that you merge, and
the suggested protected paths are set. Change that, or turn it off, in the
repository's **Fix setup**.

A new, empty repository works too: when its first fix starts, Kaido commits a
`README.md` to its default branch, since a fix needs a branch to start from.

### Letting the rules choose how a fix lands

Each repository has a strategy: open a pull request, merge to a branch once CI
passes, or push a branch only. Tick **Let the rules choose** under it and triage may pick a pull request or a merge for each issue, as your rules
say. When the rules say nothing, the strategy applies. A merge is offered only
if the repository has a **Merge into** branch; you can set one while the
strategy is a pull request. Checks before merging, protected paths and "Always
ask before fixing" apply as before.

For example, with the box ticked and `dev` as the branch, these rules:

> Bugs: fix them and merge into dev.
> Feature requests that look useful: build them straight away, always as a pull
> request. Do not ask me first.

Bugs then land in `dev` when CI passes, and a feature arrives as a finished pull
request for you to judge. Reports are written by the public, and the model reads
them: with the box ticked, a report that sways it could get a change merged
into that branch, so point it at a branch you test before releasing.

### What Kaido recommends for a pull request

Kaido looks at each open pull request on GitHub that is not a draft and says
what it recommends, with a sentence or two why. It uses the same AI model as triage, about one request for each new commit; without a model only the fixed
rules speak. The model sees the diff, the description and a few places in the
code, not the whole app, and anybody can write what it reads. So it is advice:
look yourself where a mistake would hurt.

### Letting Kaido merge and close pull requests

The fixer works on open pull requests by one rule, under Settings, Fixer. It
adds commits and leaves the merge to you, until you turn on **May merge and close
by itself**. It then judges each open pull request by the rule, on the
triage schedule: merge it once its checks pass, put it right first, close it as
out of date, or leave it for you. An update by Renovate or Dependabot does not
wait for the schedule: it is judged within minutes of its checks passing, and
you are asked only if the fixer leaves it to you. Its card says which and why.
GitHub holds the checks of a pull request that a workflow opened with its own
token, as Changesets does. Where such a pull request in the repository itself
only raises versions, writes release notes and removes used change files, Kaido
starts its checks with a commit without changes. Once they pass, it is judged
like the others.
An app can add to the rule for its repositories.

Read the rule before you turn it on. The default merges small updates by
Renovate and other dependency bots and such releases, which can publish a new
version, and leaves people's pull requests to you.
Whatever the rule says, these stay with you: pull requests from forks, protected
files, a review that is missing or asks for changes, failing checks or none, and
what a fix run opened.

A pull request's text and release notes can be written by anybody, and the model
reads them. Kaido checks the limits above itself, but a text that sways the model
could still get a pull request with passing checks merged or closed. Use branch protection, and
name protected paths, where that would hurt. Each judgement is a session on your
Claude account: at most 10 in 24 hours for each organization, unless you set
another limit in the Fixer settings, besides those you start with **Run the
fixer**.

### Severity

Triage says what kind each issue is and rates bugs from S1 (down,
data lost or people exposed) to S4 (small or cosmetic). Your rules can define
the levels differently. You can change both on the issue; your choice stays
until you clear it.

### Telling the fixer something

On an issue, write a **Comment**. A running session
gets it at once, and so does one whose pull request is still open, also when it
is with you. Codex cloud takes no message while a session works: there it gets
the comment as soon as its turn ends, before Kaido looks at the result. Every later fix run of the issue has it. It starts no run.

### Who decides what is wrong

A report is a claim. Triage cannot see your code, so it says what
was reported, not that it is right. The fixer reads the code, checks the
problem, looks for the cause and chooses its own fix, also when the report
proposes one and also for a trusted request. When it is done it writes a note
for the person who merges: how it checked, what it did differently, what could
break and what it did not check. You find it on the fix run and in the pull
request. Kaido takes out secrets and makes links and mentions harmless there,
but does not check what it says. The note is in the commit message too, as the
session wrote it.

### Instructions for the fixer

There are three places, each for something else:

- **General instructions** (Settings, Fixer; up to 2000 characters): what holds
  for all your repositories.
- **A repository's fix setup** (up to 4000 characters): what holds for that one
  alone. It adds to the general text, and wins where the two conflict.
- **`CLAUDE.md` or `AGENTS.md` in the repository:** how to work with its code,
  also for people and other tools. The fixer is told to follow them as they are
  on the base branch, so that a report or an open pull request cannot change
  them. Both texts in Kaido come before them.

Every fix and every session on a pull request gets the first two, and triage takes them into account. They are your own words and the fixer follows them,
so put no secrets in them; email addresses are kept, for commit authors.
Without them a fix session pushes its one branch and opens nothing. With them
it may also, if they ask, push one more branch whose name starts with
`claude/extra-` and open a pull request in another repository. Kaido never
takes that branch for the fix, and does not check or merge it or the pull
request: review them yourself. Those rules are what the session is told, not a
lock: what it can reach is what your Claude account and its GitHub access
allow.

Unless your texts say otherwise, a session runs lint, type checks and the tests
its change is likely to break, and leaves the full suite to your checks. Where
no checks run the tests, it runs the full suite once itself. If your CI has
little room, or a lot of it, say here how much to test before a push.

A session does not wait for the checks on what it pushed: Kaido watches those. If
it needs a CI job before that, it gives up when no machine has picked it up
within 5 minutes, and says so in its note. If your own runners often queue for
longer, name another time here.

Just before those checks a fix session merges the newest base branch into its
own branch, once, and then pushes even if the base branch has moved again. A
session on a pull request does that only if there is a conflict. If your team
wants it otherwise, say so here.

A test that was broken or flaky before, a session leaves to a branch that fixes
it already. Else it fixes it only where its own checks need that, or reports it
once. If your team wants it otherwise, say so here.

For example, for a fork:

> When a fix is also useful upstream (owner/name), open one small pull request
> there. Make its branch, `claude/extra-` and a short name, from upstream's
> development branch. Put only that fix on it, in upstream's style and wording.
> Leave out anything private and anything copied from a report, also in commit
> messages and the description. If you cannot open the pull request, push the
> branch and give the compare link at the end of your note.

The session can open a pull request upstream only if its GitHub access allows
it. Its note is on the fix run.

### Changes in other repositories

A fix can need a change in another repository, for instance in shared docs. The
fixer does not write there, unless you name the two as a pair (below). It asks, and that becomes an issue for the app
that uses the other repository. When you approve its fix, a session of its own
makes the change on one branch there, under that repository's own fix setup. A
first fix that depends on it waits and then goes on by itself; if you decline,
or after 14 days, it asks you how to go on.

The other repository must be linked, with fixing on. To approve such changes
ahead, list the repositories under **Changes in other repositories** in the fix
setup of the one that asks. A change then starts without you only if the first
fix came from a trusted report. With "Ask before fixing reports from people who
aren't trusted" off, one an app sent with its key and an address counts too. What a private
repository asks of one that others can see always waits until you have read it.

For pairs such as an app and its server, turn on **The same session may make the
change there** below that list. Where triage sees that both need a change, the
fix then gets the other repository from the start, pushes one more branch there
and opens a pull request, so that both are ready together. The conditions above
hold; where they are not met, or for a confidential issue, a session of its own
makes the change as before. Kaido does not merge the two together: the second
pull request lands by its own repository's rules, or you merge it. The fixer's
account at GitHub needs write access there, and its provider has to take more
than one repository for a session. It holds for one direction: turn it on in the
server's setup too if its fixes may change the app.

If a session finds that the whole issue belongs in another repository of the same
app, it hands the issue over. You get a card that suggests the fix there, or it
starts by itself under the same conditions as above. If only another app uses
that repository, it becomes an issue there and the first one waits for it.

### When the fixer stops

A session may end without a change. "Already fixed" and "not a bug" close the
issue and tell the watchers. When you chose the fix yourself, "not a bug" comes
back to you instead, and approving it closes the issue. "Needs a person" sends
it to you as a card: what the issue is about, what is asked, and a button
for each answer, the recommended one first. You can always type another answer. If triage starts the next fix before anybody answered, it becomes a
pull request and is not merged. A trusted request closes by
itself only when it is already fixed; "not a bug" is up to you. The fixer never
closes an issue with a comment it had not received. An issue that got a new report after the session started is triaged again. The
session has read what the public wrote, so check closed issues if that matters
to you.

### Who can start a fix

A fix starts by itself only for requests by admins, by the people under
**Settings, Trusted requesters** and by accounts an app may vouch for. For
everybody else's report triage recommends and you press Fix, whatever your rules
say. To let triage start those too, turn off "Ask before fixing reports from
people who aren't trusted" under **Rules**. "Always ask before fixing" is each
app's own switch beside it.

### Repositories every session may read

Under **Settings, Fixer** you can name up to five repositories, such as shared
packages, that every fix and every session on a pull request may read, in all
your repositories. None is set at first. Say what each holds: the session is
told, and looks there when it needs to. It is told to change nothing in them.

- A session starts with the private ones, and clones a public one itself when it
  needs it. Each repository that it starts with costs usage: Claude Code loads
  the `CLAUDE.md` of each into every turn, and then not the `.mcp.json` of the
  one it fixes.
- Kaido's GitHub App needs access to all, and the fixer's own account at GitHub to
  the private ones: a session that should start with one it cannot open does not
  start.
- A private one is left out where the repository being worked on may be public.
- What only one app's fixes need belongs on that app's own list, in its fix
  setup. Triage gives those to a fix that needs them.
- Where fixes in one repository always need another, such as an app and the
  server it calls, say so under **Rules**: "Fixes in acme/app also read
  acme/server." Triage then names it with each fix there. It has to be on the
  app's list or linked in Kaido.

### When something stood in the fixer's way

The fixer can file an issue for a problem outside its task: a permission or tool
it lacks, a separate bug, or something wrong with Kaido. It is marked as filed by
the fixer, and a fix for it needs your approval, unless you turn on "Fix what the
fixer files itself" under **Rules**. Then it starts by itself where the fixer was
working on something that began with somebody trusted. That includes what it only
noticed for another repository, such as the same bug there: this is filed for the
app that uses that repository, and still needs your approval if another app that
uses it has you asked before every fix. A change that a fix needs in another
repository follows the list above instead. Triage still comes first.
While it fixes something it filed itself, only what that fix needs is filed too,
and only where it all began with somebody trusted. The rest stays on the run.
Choose under **Settings, Fixer** which app gets the problems with Kaido itself;
without one they stay on the run.

Where the fixer could read a private repository and others can see the app's
issues, Kaido files it as a confidential issue. A fix for it in a repository
that others may read waits for your approval, whatever the settings. Read the
issue first: Kaido takes out secrets and addresses, but cannot know what else is
private.

A run that such a change would let go on waits for the issue and goes on by
itself once you close it as fixed, or its fix is merged. For a fix in Kaido it
waits until your Kaido has started again, so deploy the fix with that start.

### Reproducing bugs first

Two boxes in a repository's fix setup, both off at first.

- **Reproduce bugs with a failing test first.** For a bug that a
  test can prove, one session writes the smallest failing test and pushes only
  that. A second starts from it, checks the test, corrects it if it is wrong,
  and fixes the bug. Both are one fix run.
- **Only fix bugs that were reproduced.** A bug the first session could not
  reproduce goes to you with what it tried. Without this box a second session
  gets those notes and looks for the cause. It fixes the bug only if it finds
  one, and else sends it to you. Bugs a test cannot prove are fixed as usual.

**Reproduce** on what triage found to be a bug writes the test and stops there. The issue
stays as it is, and a later fix starts from the branch. The branch with only
a failing test is never merged and gets no pull request. Kaido does not run
the test itself: it takes the session's word that it fails.

A confidential issue is never reproduced on its own, as the pushed test would
show others what is wrong. Its fix brings the test with it.

## A problem with Kaido itself

**Report a problem**, in the sidebar and at the top on a phone, files an issue in
your own install; nothing is sent to anybody else's Kaido. The first
report adds an app named Kaido to your first organization, or uses the app you
already have with the slug `kaido`.

To have such issues fixed, fork Kaido, give your GitHub App access to the fork,
connect it on the app's repositories tab. A fix reaches your
install when you build and deploy it from the fork: the published image does not
have it.

## What leaves your server

| To                        | What                                                                                                            |
| ------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The model (`KAIDO_LLM_*`) | Report text, metadata, rules, titles                                                                            |
| The embeddings service    | Report text                                                                                                     |
| The fixer and the forge   | A task holding report text, quoted as untrusted data, with addresses and secrets scrubbed; titles and summaries |
| Your SMTP server          | Addresses and notices                                                                                           |
| Your PCP, if connected    | The tool calls a fixer asked for and you allowed, and searches for tools by it and by triage                    |
| Your app's webhook        | Issue number, title (not of a confidential issue), status, your reporter id, the notice                         |

## Limits

Run one container: rate limits are kept in memory, and the scheduler runs in the
app process.

## Backups and upgrades

Back up Postgres (`docker compose exec postgres pg_dump -U kaido kaido`) **and**
`KAIDO_SECRET_KEY`; with the fixer, its login volume too (or sign in again).
To upgrade: back up, `git pull`, `docker compose up -d --build`. Migrations
apply on start.

Before you go back to a version from before confidential issues, turn off
pushing issues to the repository for every app. That version does not know which
issues are confidential, and would publish them there. Turn off the portal too:
it would show their pages to those with the link.

### Deploy each new image by itself

For a repository with this workflow (a fork, say) and Coolify 4. After the
image of a commit on `main` is published, the last job of
`.github/workflows/ci.yml` asks Coolify to deploy. Without its two secrets it
does nothing.

In Coolify:

1. Settings > Advanced: turn on API access.
2. The application builds `deploy/published.Dockerfile` (build pack Dockerfile)
   from `main`. In a fork, name your own image in that file.
3. The application's Advanced page: turn off Auto deploy, which would deploy at
   the push, before the image exists. Set Build cache to "Rebuild from scratch
   every time" (older versions: "Disable Build Cache"), so that a deployment by
   hand pulls the image too. The job asks for that itself.
4. Keys & Tokens > API Tokens: create a token with the permission `deploy` and no
   other. Where your version offers it, limit its access to this application.
   Note when it expires.
5. The application's Webhooks page: copy the deploy webhook that needs
   authorization. It has to start with `https://`.

In GitHub, Settings > Environments: create `production`, allow only the branch
`main` to deploy to it, and add two environment secrets. As repository secrets
they work too, but then a workflow on any branch can read them.

| Secret                   | What it is                  |
| ------------------------ | --------------------------- |
| `COOLIFY_DEPLOY_WEBHOOK` | The address of the webhook  |
| `COOLIFY_DEPLOY_TOKEN`   | The token, without `Bearer` |

The job fails when Coolify cannot be reached, refuses, or queues nothing. A
deployment that fails later shows only in Coolify: turn on its notifications. To
try again, run the failed job again. An old run that is started again does not
move `main` back, so it deploys the newest image.
