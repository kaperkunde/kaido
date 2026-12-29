- Connecting a session provider, and allowing it private work or use without a
  limit, is now done only by an admin in the browser, under Settings, Fixer. The
  MCP tool `connect_fixer_provider` is gone, and `update_fixer_provider` only
  takes these back. Turning a provider on or off, and the order, stay in MCP.
- A session provider's address may still be in your own network, but no longer a
  link-local one (`169.254.x.x`).
- A fix that waits for a new version of a package now counts from the merge where
  a person merged the fixer's work for it, also if the issue was closed later.
