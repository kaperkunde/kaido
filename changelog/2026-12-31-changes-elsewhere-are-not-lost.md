- **A change that a merged fix still needs in another repository is no longer
  lost:** where Kaido does not file it by itself, the card says why, shows the
  whole text and where it goes, and "File and close" files it and closes the
  issue. "Close without filing" says that the change is then dropped. Over MCP it
  is `unfiled` in `list_review_queue`, and `file_fixer_finding` closes the issue
  too.
- The fixer checks that nothing private is in such a change before it hands it
  over. Only where it is not sure does a person read it first.
- Issues lists the changes whose issue was closed before anybody could file them,
  each to file or to drop. Over MCP: `list_unfiled_changes` and
  `drop_fixer_finding`.
