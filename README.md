# kaido

Kaido (改道, "the way of change"): full-circle automated support for freelancers and small dev teams. Takes user feedback from in-app messaging, webhooks and an API, matches it against GitHub issues, fixes them, and opens PRs per repository rules.

## Self-hosting

Put the variables of `.env.example` (and `POSTGRES_PASSWORD`) in `.env`, then
`docker compose up -d --build`. The first start prints a setup token for
`/setup`.

See [ARCHITECTURE.md](ARCHITECTURE.md) and [CONTRIBUTING.md](CONTRIBUTING.md).
MIT licensed.
