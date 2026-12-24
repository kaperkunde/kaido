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

| Field             | Required |                                     |
| ----------------- | -------- | ----------------------------------- |
| `reporter`        | yes      | Your stable id for the person       |
| `text`            | yes      | Up to 10,000 characters             |
| `email`           | no       | Their address                       |
| `emailTrusted`    | no       | Your app has confirmed it           |
| `reporterTrusted` | no       | The account is one your team trusts |
| `issueId`         | no       | The issue number a reply answers    |
| `metadata`        | no       | Up to 20 keys                       |

Answer (201): `{ "id", "issue", "outcome" }`, where `outcome` is `new`,
`merged`, `maybe_duplicate` or `reply`. Errors are RFC 9457 problem documents.

**Trust.** A report without an `email` is _anonymous_. Apps refuse those by
default (403); allow them in the app's settings. Anonymous reporters never get
updates.

**Trusted accounts.** `"reporterTrusted": true` says that the signed-in account
is one your team trusts, such as your own. Its report is then handled like a
trusted requester's issue: it is always fixed, whatever the reviewer would have
refused, also without an `email`. It counts only

- with a key that an admin allowed to say so, in the browser, on the app's API
  keys page. That is off for every key, and an MCP client cannot turn it on.
- for a new report of up to 8,000 characters. A reply is never trusted, and after one by the same account
  a person decides.
- while the key is allowed. Stopping or revoking it also ends the trust in what
  is not merged yet.

The answer then has `trusted`: `false` means that it did not count and the
report was handled like any other. Set the field on your server, from your own
list of accounts, never from what a browser sends. Send it with their replies too,
which are then accepted without an `email`. Send an `email` if the
person should get updates and questions. A Kaido from before this field refuses
it with a 400.

**Limits** per minute: 120 per address, 60 per key, 20 per reporter. 64 KiB per
request.

## A client for it

What a server that sends reports should do:

- **Off without a key.** With no key set, hide the form and the tools.
- **Send the key only to your Kaido:** over https, following no redirects.
- **Try again** after a network error, a timeout, a 429 (wait `Retry-After`) or
  a 5xx, a few times at most. Any other 4xx fails again the same way.
- **Send once.** Give every try of one report the same `Idempotency-Key` header
  (1 to 200 characters, a UUID for example). Kaido stores it once and answers as
  the first time; the key with another text or reporter is a 409. An older Kaido
  ignores the header. The key is for one report, not for a problem that comes
  back: the same text joins the issue that has it by itself.
- **Trust an address only if you checked it.** Set `emailTrusted` for a
  signed-in person's confirmed address, never for one typed into a form.
- **Leave out** passwords, tokens and keys, query strings, and other people's
  names, addresses and messages. Kaido shows the text and the metadata to the
  team and to the AI issue reviewer.
- **Limit people yourself.** All your reports share the limits of one key.

**Reports by software.** For an AI agent, or a server that notices a problem
itself, use a fixed `reporter` such as `agent:<name>` and the metadata
`"source": "agent"`, which the reviewer sees. Without an `email` these are
anonymous, so the app has to accept that level. That opens its portal to
anonymous reports too, if the portal is on.

**Software people run themselves** cannot hold a key: whoever has the software
has the key. Link to the app's portal page instead.

## Webhooks

Set a URL in the app's settings. Each notice is a `POST` with
`x-kaido-timestamp` (seconds) and `x-kaido-signature`:
`sha256=` + HMAC-SHA256 of `<timestamp>.<raw body>` with the app's signing
secret. Reject old timestamps. Non-2xx answers are retried; dedupe on `id`.
The URL must be public.

With the portal on, `issue.url` is the private link to the issue's status page.
Whoever has it can open the page, so show it only to the reporter the notice is
about.
