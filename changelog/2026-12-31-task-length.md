- Kaido no longer has a limit of its own for the length of a fixer's task. A task
  may be as long as the session provider says it takes (`limits.task_chars`).
  Only what is longer than that is still shortened, or sent in a message after
  the task. A provider that names no limit gets up to 20,000 characters, as
  before.
