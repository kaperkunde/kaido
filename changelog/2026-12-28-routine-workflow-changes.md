- Routine workflow changes of the fixer (concurrency, caching, versions) can
  merge like any other fix. Turn it on for each repository in its fix setup,
  under the paths a fixer must not change; it is off until you do. Kaido's AI
  judges each change, and anything about permissions, secrets, triggers, deploys,
  new actions or weaker checks still waits for you, with the reason.
