- A fix session now gets what your app sent along with a report, such as its
  version or a log line, and the timeline of a fix run that your report or
  comment names ("fix run #12", or its link). For an issue the fixer filed, it
  gets the timeline of the run it was filed in. A run that may hold something
  private is not given to a fix in a public repository, and the task says so.
  Where a report points to a log or file that the session cannot see, it asks for
  it or says that the cause is not confirmed, and does not guess.
