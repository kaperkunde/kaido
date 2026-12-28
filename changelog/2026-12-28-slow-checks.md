- With slow checks and few machines, fixes no longer go to a person while the
  machine is still working. Each check has its own time limit from when it
  starts, and waiting for a machine does not count. The limit is a setting per
  repository, 60 minutes at first, and Kaido can suggest one from past checks. A
  late fix that waits for a person lets the next one go after an hour.
