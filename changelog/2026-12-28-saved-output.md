- Fix and pull request sessions are told to read long output that Claude saved for
  them with its file tools, not with a shell command. Such a command could stop
  them for a permission, which Kaido declines. The words that come with a declined
  permission now name that way too.
