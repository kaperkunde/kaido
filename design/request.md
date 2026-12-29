# New cards for issues and pull requests, six clear states, chat and comments

Build all of this in ONE pull request. Don't split it and don't file parts of it as separate issues. It merges into main once the checks pass.

The design, with made-up examples, is `design/cards-and-states.html` on branch `claude/brave-edison-pb42zq` (`git fetch origin claude/brave-edison-pb42zq`, then `git show FETCH_HEAD:design/cards-and-states.html`). Render it and look at it, wide and at 390 px. Use the app's own tokens and components. Don't merge that branch and don't add the file to main.

Do the parts in this order.


## PART 1: ONE STATE, ONE OWNER

One function in lib/core works out the state of an issue or pull request, with its reason and who acts next. Lists, cards, counts, badges, the issue page and MCP all use it. The states:
- Triage: triage is reading, or writing its question. Also a new issue, a reporter's answer, a reopened issue the fixer never had.
- Needs you: a question from triage or the fixer, a permission or tool to allow, an app to choose, a fix that failed or was stopped, a branch without a pull request, a pull request a person must merge.
- Fixing: in line, working, tests running, in a batch.
- Waiting: for the reporter, an issue, a pull request, a release, a machine, Claude usage, or fixing being switched on. It says for what, and goes on by itself.
- On hold: a person pressed Hold. It says who.
- Done: with the reason.
"Open" and "Fix running" are no longer shown to anyone.

Rules:
1. Triage or the fixer owns an issue, never both. The fixer takes over when its run starts and keeps it. After that triage can't run on it, not from the schedule, a button or MCP, and "Triage again" can't end a fixer's session.
2. One live run per issue. A run whose pull request waits for a person counts as live, so no second run starts beside it. "Fix" then continues that run, with its branch and pull request.
3. A fix that fails or is stopped becomes Needs you: "Try again?". So does a branch without a pull request. If that branch is merged later, the issue is done.
4. Hold holds until a person presses Resume. Neither triage nor a report ends it. Resume puts the issue back where it was. A hold behind another issue is Waiting and ends by itself.
5. Close ends a working session too, and no pull request opens afterwards. Reopen gives the issue back to its owner.
6. A reporter's answer starts triage or the fixer right away, whatever the schedule is.
7. One question at a time. The newest question shows, and a fixer's question is never lost because triage asked something before.
8. If settling a run throws, a later tick repairs the issue's status.
Stored enum values and MCP tool names stay. MCP answers get the new state beside the old fields. A migration must leave what the version before it reads, and existing issues must land in the right state.


## PART 2: ONE CARD

One component for issues and pull requests, on every screen that shows one. From top to bottom:
1. Heading: severity (or Feature, Update, Question where there is no severity), then app and number ("Shop #12", "Shop PR 40"), large and linked, then the title. A pull request that fixes an issue takes that issue's severity and title. State at the right: a dot, the state and its reason ("Fixer needs you · 2 h"). On a phone the state is above.
2. Summary, one to three sentences.
3. The question, only when there is one.
4. One row of buttons. Nothing comes below it.
Only severity or type looks like a badge. Severity and type can still be changed, on the issue page.
What the cards show now below the buttons or as extra lines (reasoning, notes, reports, checks, links to the run and the session) moves to the issue or pull request page. What a person must know to decide goes in the summary.

Buttons: the recommended answer first, blue, then the question's other answers. Then a group in fixed order: Merge (pull requests), Triage (until the fixer has started), Fix, Close, Hold. Then, at the right, Chat and Comment. A button that is already the answer isn't repeated, and one that can't be used is left out. No "More", no hints beside or below. "Fix" also covers today's Retry, Have it fixed, Fix and merge, and Fix then merge. Close asks for the reason in a small dialog. On Hold, the button is Resume. Merge confirmations that protect something (no checks, protected files, a hold) stay, as a dialog after Merge.
When the work belongs in another repository of the organization, the recommended answer is "Move to X" and pressing it moves the issue there and starts the fix.
Permission, tool, app choice, blocked merge, failed fix and paused fixer cards use the same component.



## PART 3: CHAT

"Chat" opens the conversation about an issue or pull request: beside the card on a wide screen, full screen on a phone. It starts with the open question.
- It talks to whoever owns the issue. Before the fixer starts that is triage: the configured model, with the issue, its reports and comments as context. After that it is the fixer: the text goes to its session, or continues it when it ended. A pull request that no fixer worked on gets a fixer when the text asks for a change.
- Replies show in the chat, from both. The conversation is stored, and later triage and fix runs read it.
- What a person writes can move the issue: answer the question, start or continue the fix, hold, resume, wait for another issue, ask the reporter, move it to another repository, close it. Each goes through the existing registry action, in that person's name and with that person's rights. The chat then shows a line such as "Needs you → Fixing".
- Only the person's own text can cause this. Report text, pull request text and check output are quoted as untrusted and can't. If it isn't clear what the person wants, triage or the fixer asks. Merging isn't done from chat: the answer shows the Merge button, with its usual confirmations.
- The monthly model cap, a paused fixer and confidential issues work as elsewhere. If the model or session can't answer, the chat says so and keeps the text.
- The same is an action in the registry, so it is an MCP tool too.


## PART 4: COMMENT

"Comment" opens a text box under the buttons with three buttons: Comment, Comment and send to triage (or to fixer, whoever owns it), Cancel.
- Comment only adds the text to the issue. It starts nothing. Triage and the fixer read it on their next turn.
- Comment and send also starts or continues them.
- A comment is also posted on GitHub or Forgejo when the issue has a copy there, or on the pull request. The box says where it goes, and says "Anyone can read it there" when that repository is public. Never for a confidential issue or a private report, and never with an address or a reporter's private words. A failed post is tried again and never lost, and never posted twice. Comments by people on the forge come in as comments on the issue, as information and not as instructions, unless the writer is a trusted requester.
- The existing MCP tools for comments keep working as they do now.


## WORDS THE MODELS WRITE

Change the triage prompt, the card prompt, the fixer's form and the pull request form, and check the result in code (send it back once, then fall back to a fixed text):
- The summary says what is wrong or wanted, and what a person needs to know to decide. Plain words, no file names.
- The question is one short sentence that ends with a question mark and asks exactly what the first button does.
- An answer is a button: at most four words, no explanation behind it.
- Nobody says "I" on a card. Chat may.
- Not: "Close this one for the phone app? I ask for the wording change on PCP separately." But: "Move this issue to PCP and fix it there?" with the button "Move to PCP".


## TESTS

Next to the code: every state and its reason from the stored values; each of the eight rules; which buttons show, and in which order, for each state of issues and pull requests; chat moving an issue, and report text that tries to; comments to the forge, with public, private and confidential; the migration on rows of every old status. Check the screens at 390 px and wide against the design.
Update ARCHITECTURE.md, docs/mcp.md and the changelog.

Where the faults of part 1 are in the code: `design/faults.md`, beside this file.
