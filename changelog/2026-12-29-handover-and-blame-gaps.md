- A session can now hand its whole issue to another repository through the MCP
  tools too. The fix there merges by itself where that repository's fixes do,
  and the first run names the branch if commits were left on it.
- A test that fails now and then no longer counts against a change because it
  passed once without it: Kaido first tests the target branch by itself.
