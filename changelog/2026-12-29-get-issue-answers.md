- `get_issue` answers again for an issue whose app has a repository to fix in,
  and no longer holds what that repository's fixer is told. When an answer over
  MCP has a key or a text length its schema does not allow, Kaido now drops the
  key or cuts the text and logs it, instead of refusing the whole answer.
