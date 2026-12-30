- A failure on a main branch leaves the overview once its issue is closed. After
  a fix, the page of main branches says that it waits for the workflow's next
  run: a pass settles it, and a failure opens the issue again. What fails is now
  shown on the same cards as issues and pull requests, with a button to its run.
  Over MCP, `list_main_branches` has `fix: next_run`, `fixedAt`, `issueOpen` and
  `settled`, and `failing` no longer counts what is closed.
