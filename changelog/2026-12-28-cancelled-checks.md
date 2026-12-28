- A check that was cancelled, or never got a machine, no longer counts as failed.
  Kaido starts it again by itself, with a commit without changes, once Merge was
  pressed or where it works on pull requests by its rule. The fixer does not
  start for it, and you are asked only after two tries in vain. A check that ran
  into its own time limit still counts as failed.
- With batches on, the slow checks on a pull request itself no longer make it
  "failed" in the list or start the fixer: its batch runs them. A batch whose
  tests were cancelled is tested again and blames nobody.
- Over MCP: `checks` can be `cancelled`.
