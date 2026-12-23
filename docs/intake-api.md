# Intake API

`POST /api/v1/reports` with `Authorization: Bearer <app API key>`. Call it from
your server: the key must not reach a browser. The full schema is at
`/api/v1/openapi.json`.

```bash
curl -X POST "$KAIDO_URL/api/v1/reports" \
  -H "Authorization: Bearer $KAIDO_API_KEY" \
  -H "content-type: application/json" \
  -d '{"reporter":"user-42","email":"sam@example.org","emailTrusted":true,"text":"Sync fails"}'
```

| Field          | Required |                                  |
| -------------- | -------- | -------------------------------- |
| `reporter`     | yes      | Your stable id for the person    |
| `text`         | yes      | Up to 10,000 characters          |
| `email`        | no       | Their address                    |
| `emailTrusted` | no       | Your app has confirmed it        |
| `issueId`      | no       | The issue number a reply answers |
| `metadata`     | no       | Up to 20 keys                    |

Answer (201): `{ "id", "issue", "outcome" }`, where `outcome` is `new`,
`merged`, `maybe_duplicate` or `reply`. Errors are RFC 9457 problem documents.

**Trust.** A report without an `email` is _anonymous_. Apps refuse those by
default (403); allow them in the app's settings. Anonymous reporters never get
updates.

**Limits** per minute: 120 per address, 60 per key, 20 per reporter. 64 KiB per
request.

## Webhooks

Set a URL in the app's settings. Each notice is a `POST` with
`x-kaido-timestamp` (seconds) and `x-kaido-signature`:
`sha256=` + HMAC-SHA256 of `<timestamp>.<raw body>` with the app's signing
secret. Reject old timestamps. Non-2xx answers are retried; dedupe on `id`.
The URL must be public.

With the portal on, `issue.url` is the private link to the issue's status page.
Whoever has it can open the page, so show it only to the reporter the notice is
about.
