- Over MCP, `get_issue` no longer carries the lists of repositories on every
  call, which made its answers several times longer in a large organization. Name
  the ones you need in `repos`: `moveRepos`, `fixRepos` or `readRepos`.
