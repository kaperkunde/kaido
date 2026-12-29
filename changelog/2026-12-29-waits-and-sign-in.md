- Signing the fixer in to a session provider is now done only by an admin in the
  browser, under Settings, Fixer. The MCP tools `start_fixer_login` and
  `finish_fixer_login` are gone.
- What a fixer asks for again gets a card of its own, and an answer counts only
  for the card it was given on. A private repository goes only to a session at a
  provider that may have it: the fix goes on in a new session there.
- An update waits as long as the presets say that your Renovate settings extend.
  Where one cannot be read, Kaido asks you. Releases that the fixer adds to an
  update have to be old enough too.
