- A fix for a report by somebody who isn't trusted now waits until you press Fix,
  however it came in. Triage still reads it and recommends. Requests by admins
  and trusted requesters start by themselves as before. On for everybody, also
  existing installs; turn it off under Rules, "Ask before fixing reports from
  people who aren't trusted". New migration. Over MCP: `set_ask_first`, and
  `askUntrusted` in `get_rules`. A fix also no longer waits only because triage's
  new title or summary may name a private repository: that text is left out.
