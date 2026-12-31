- Fix and triage sessions start with much less text of Kaido's own: little more than half of
  it. A fix looks up more of the rules that only some fixes need, at
  `/api/v1/docs/<topic>` or with `read_docs`. Triage by sessions now looks things
  up too, at `/api/v1/triage/<topic>` with a token that only reads and ends with
  its session: the longer rules, what the other repositories hold and the
  instructions for the fixer. So longer issues fit a session provider with a
  limit. An install without https keeps everything in the task.
