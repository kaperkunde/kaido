- **Fixes to the app itself merge without you again:** where Kaido judges the
  fixer's own workflow changes, it took nearly every changed file for a script
  that a workflow runs, also source files, tests, pictures and Markdown, and
  asked you. Now only what a workflow can run to publish, deploy or use secrets
  asks you, such as a deploy script or a Dockerfile.
