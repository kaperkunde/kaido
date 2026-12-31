- A normal request no longer fails with "The task is too long". Other fixes at
  work in the same repository could push it out of the task. Kaido's own rules
  are also shorter now: a task has those that every session needs, and one line
  for each longer topic, which the session looks up when it needs it, with the
  tool `read_docs` or at `/api/v1/docs/<topic>`. What earlier sessions wrote
  comes in a message after the task where there is no room for it. If a task
  still does not fit, the error says what takes the room.
