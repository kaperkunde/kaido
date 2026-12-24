# kaido

Kaido (改道, "the way of change") is self-hosted support for small dev teams.
Reports come in from your app, a public portal or a forge's issues. Duplicates
are merged, an AI issue reviewer decides what happens next (or asks you), fixes
run as coding-agent sessions that open pull requests, and the people who
reported hear about it.

- **In:** `POST /api/v1/reports`, portal pages, GitHub and Forgejo issues,
  outages from Uptime Kuma.
- **Out:** email, signed webhooks, forge comments.
- **Admin:** a web UI and an MCP server with the same actions.

## Quick start

Needs Docker with Compose.

```bash
git clone https://github.com/kaperkunde/kaido.git && cd kaido
cp .env.example .env
```

Fill in `.env`: `POSTGRES_PASSWORD` (letters and digits), `KAIDO_AUTH_SECRET`
and `KAIDO_SECRET_KEY` (`openssl rand -base64 32`, once each). Then:

```bash
docker compose up -d --build
docker compose logs kaido   # prints the setup token if you set none
```

Open <http://localhost:3000/setup>, enter the token and create the first admin.
The wizard then walks through an organization, an app, a repository, an API key
and a test report.

Before real users: a TLS proxy, `KAIDO_URL` set to the https address, SMTP, a
model and an embeddings key. See [docs/self-hosting.md](docs/self-hosting.md)
for every setting.

## Docs

- [Self-hosting](docs/self-hosting.md): settings, mail, models, forges, the
  fixer, data, backups, upgrades.
- [Intake API](docs/intake-api.md)
- [Outages from Uptime Kuma](docs/uptime-kuma.md)
- [MCP](docs/mcp.md)
- [Architecture](ARCHITECTURE.md), [Contributing](CONTRIBUTING.md),
  [Security](SECURITY.md)

MIT licensed.
