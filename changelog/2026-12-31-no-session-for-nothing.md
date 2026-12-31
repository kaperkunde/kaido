- Where the fixer may merge and close by itself, it no longer starts a session
  for a green pull request when the answer is known: one that waits for a step
  outside the code, or one that it left to you before and that was only rebased
  since. "Run the fixer" still has a rebased one looked at anew.
