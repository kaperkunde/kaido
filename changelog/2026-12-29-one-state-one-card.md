- Every issue and pull request now has **one state** that says why and whose move
  it is: Triage, Needs you, Fixing, Waiting, On hold or Done. "Open" and "Fix
  running" are gone. Once the fixer has begun, triage no longer takes an issue
  back; a fix that failed or stopped asks whether to try again; Hold lasts until
  you press Resume; and closing an issue also ends the session at work on it.
  All of them show as **one card**, with one question and one row of buttons, on
  every screen. **Chat** beside the card talks to triage or the fixer, and what
  you write there can also answer, start, hold, move or close the issue.
  **Comment** adds a comment and posts it on GitHub or Forgejo where the issue
  has a copy, and what people write there now shows in Kaido. Work that belongs
  in another repository can move there with one press. Over MCP these are the new
  tools `chat`, `get_chat`, `add_comment`, `move_issue`, `resume_issue`,
  `hold_pull_request` and `resume_pull_request`, and answers have the new state
  beside the old fields.
