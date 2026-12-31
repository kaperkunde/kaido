- A fix can make the matching change in a second repository itself, for pairs such
  as an app and its server. List the second one under "Changes in other
  repositories" in the fix setup of the first and turn on "The same session may
  make the change there". Where triage sees that both need a change, the fix
  opens a pull request in each. They merge apart, by each repository's own rules.
  Off at first, and only for work that began with somebody trusted. New
  migration. Over MCP: `companionsInSession` in `get_fix_setup` and
  `update_fix_setup`.
