# Where the faults of part 1 are

Where the faults of part 1 are, from reading the code at 02f4589. Check each one before you change it.
- A failed, stopped or branch-only run sets the issue to "open" (lib/core/review/hooks.ts:354). Triage then skips it unless a report brings news (lib/core/review/select.ts:64), and waitingForYou (lib/core/issues/waiting.ts:16) doesn't have it.
- A pull-request strategy ends in pr_open (lib/core/fix/machine.ts:2533), so the issue says "Fix running". A handover ends in pr_for_human, so it says "Open".
- The duplicate check before a new run doesn't count pr_for_human (lib/core/fix/queue.ts:174). "Triage again" during a fixer's question ends the session (lib/core/review/execute.ts:601).
- A resumed run sets fix_running only from "open" (lib/core/fix/queue.ts:104). After a question by triage the issue stays waiting_review, and the fixer's next question gets no card (lib/core/review/hooks.ts:339).
- Closing ends only paused runs (lib/core/fix/settle.ts, endPaused). Reopening doesn't look for active runs (lib/core/issues/manage.ts:127).
- A hold without an issue to wait for is triaged again at each full run (lib/core/review/select.ts:67).
- A reporter's answer sets "open" (lib/core/intake/ingest.ts:631), but triage on arrival takes only new issues and ended holds (lib/core/review/run.ts:667).
- queued, pr_for_human and PullRun checking each stand for several situations. pr_for_human is in both the final and the unfinished list (lib/core/fix/states.ts:28 and 49).
- Resuming clears the reason, outcome and error (lib/core/fix/queue.ts:80). Retry starts without the old branch or pull request (lib/core/fix/control.ts).
- If settling throws, it is only logged, and the issue stays fix_running (lib/core/fix/settle.ts:24).

The cards today: components/review/decision-card.tsx, components/pulls/pull-cards.tsx, pull-actions.tsx and block-card.tsx, components/fix/permission-card.tsx, components/pcp/tool-call-card.tsx, components/fix/waiting-fix.tsx. Overview shows pull request cards without their buttons, so a card there can ask something with no way to answer. The new card always has its buttons.
