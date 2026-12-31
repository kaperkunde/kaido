- A request that needs several repositories, such as a server and its phone app,
  is done in all of them without a person where it came from somebody trusted.
  Triage names every repository that needs a part. The parts are done one after
  the other, each by a session in its own repository, and the next one starts once
  the one before it is merged. **Fix** starts it at once.
- A change that a fix asks for in another repository of the same app no longer
  waits for your approval. In exchange a fix no longer changes those repositories
  in its own session. Where one session can build and test both, list the
  repository under "Changes in other repositories" and turn on "The same session
  may make the change there".
- What a merged fix leaves for another repository goes on there, once, and not in
  the repository that is done. Where it has an issue already, that one has it.
- Where only a setting has you asked about a change in another repository, the
  card says which, and "Always allow" turns it on. Where fixing is off for a
  repository that still needs a part, the card links to its fix setup.
- Over MCP: `allowAhead` in `approve_review`.
