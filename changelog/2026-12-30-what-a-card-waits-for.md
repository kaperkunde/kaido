- A card that waits says exactly what for, and what comes then: for CI and
  whether a machine is still missing, for a free fixer slot because the
  repository is at its limit of fixes at once, for something that stops the
  fixer from starting, or for its turn to be tested or merged. A fix behind that
  limit is now Waiting, not Fixing. Over MCP, `state.reason` has the new values
  `fix_limit`, `cannot_start`, `test_turn` and `merge_turn`.
