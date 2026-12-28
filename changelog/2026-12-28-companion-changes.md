- A fix that needs a change in another repository can ask for it. Once you
  approve, a session of its own makes the change there, on its own branch and
  under that repository's rules, and the first fix goes on by itself when it is
  merged. "Changes in other repositories" in a repository's fix setup approves
  this ahead for the ones you list. If you file what a fixer could not go on
  without, its question is answered and it waits for that issue. New migration.
  Over MCP: `companions` in `get_fix_setup` and `update_fix_setup`.
