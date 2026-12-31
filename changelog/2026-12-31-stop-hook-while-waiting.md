- Fix and pull request sessions are told to keep waiting when a hook asks them to
  commit or push while a command still runs, and to push only what they have
  checked. The stop hook of a Claude cloud session asks for that also in the
  middle of a test run.
