- Kaido now deletes the branch of a fix after its pull request: once it is
  merged, if nothing was pushed to the branch since, or once it is closed, if the
  base branch has all of its commits. Protected, default, release and deploy
  branches stay, and so does one with an open pull request. This also goes for
  fixes from before this update. Settings on GitHub are not changed.
- New under Pull requests: "Left branches" lists what coding sessions pushed
  (`claude/…`, `codex/…` or `work`) without ever opening a pull request. Open one
  from there, or leave the branch as it is. Over MCP: `list_left_branches`,
  `open_branch_pull_request` and `leave_branch`.
