- A fix or pull request session no longer starts with the public repositories it
  may read. It is told of them and clones one when it needs it, so that their
  `CLAUDE.md` files are not read at every turn, and Kaido's own tools stay there
  where the repository's `.mcp.json` names them. Private ones, those that may
  need a change too, and those a session asked for are attached as before.
