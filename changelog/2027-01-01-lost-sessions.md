- **A fix goes on by itself when its session is lost:** where a provider cannot
  tell any more whether a session still works, Kaido waits ten minutes instead of
  six hours. Then it stops that session and starts a new one, at another provider
  where there is one, and tells it which branch the first one had pushed. A
  session that ran past its time goes on at another provider too. Before, both
  ended as failed until somebody pressed Try again. The same goes for sessions on
  pull requests.
