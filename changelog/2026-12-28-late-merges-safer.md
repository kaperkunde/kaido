- A late merge asks for another press when the pull request's own change to
  protected files is not the one you saw, once the newest target branch is in it.
  If that branch has a workflow change and Kaido lacks the "Workflows" permission
  on GitHub, it asks once for each branch and then goes on (over MCP:
  `waitsForPermission` on fix runs). A skipped matrix job, which GitHub shows as
  `e2e (${{ matrix.shard }})`, counts as a slow check that did not run. Tests of
  a batch that GitHub cancels after a day without a free machine are queued
  again, and no fix is blamed.
