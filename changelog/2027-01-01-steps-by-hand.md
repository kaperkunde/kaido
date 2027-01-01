- When a merged fix leaves only a step that a person has to do, such as a setting
  in another service or a version tag, Kaido no longer suggests a fix for it. The
  card shows the steps, with "Done" to close the issue and "Leave it" to put it
  on hold. Over MCP the steps are `byHand` in `list_review_queue`. Issues that
  wait for such an issue go on once its change is merged, unless they need the
  step too.
