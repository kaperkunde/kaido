# Intake API

Software that people run themselves sends reports
[without a key](#without-a-key). Everything else uses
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
| `logs`            | no       | [Log files](#log-files), up to 5    |

Answer (201): `{ "id", "issue", "outcome" }`, where `outcome` is `new`,
`merged`, `maybe_duplicate` or `reply`. Errors are RFC 9457 problem documents.

**Trust.** A report without an `email` is _anonymous_. Apps refuse those by
default (403); allow them in the app's settings. Anonymous reporters never get
updates.

**Trusted accounts.** `"reporterTrusted": true` says that the signed-in account
is one your team trusts, such as your own. Its report is then handled like a
trusted requester's issue: it is always fixed, whatever triage would have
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

**Limits** per minute: 120 per address, 60 per key, 20 per reporter. 3 MiB per
request. A proxy in front of Kaido has to let that through: nginx stops at 1 MB
unless `client_max_body_size` says more.

## Log files

A report or a reply can carry logs, with a key or [without](#without-a-key):

```json
{
  "reporter": "user-42",
  "text": "Sync fails",
  "logs": [{ "name": "app.log", "text": "10:02:11 sync started\n10:02:14 …" }]
}
```

- At most 5 files with 1 MiB of text together, counted in UTF-8. More is a 400
  whose `field` starts with `logs`, and nothing is stored, so cut a long log yourself and
  keep its end. A file's name takes 1 to 100 characters.
- Text only, as a JSON string: no archives and no base64.
- They are for the team and for the session that fixes the issue. Triage hears
  only their names and sizes. They are on no public page and are never copied
  to GitHub or Forgejo.
- Kaido takes out what looks like a secret or an email address before it stores
  them. It cannot know everything: leave out what you would leave out of a
  report's text.
- They are deleted after 30 days, or with the report.
- With a key, the answer has `logs`, how many files are stored. Empty ones are
  left out. An app that holds 500 MiB of logs (100 MiB of those sent without a
  key) gets no more until old ones are deleted: the report is taken, without its
  files.
- A Kaido from before this field refuses it with a 400: send the report again
  without it.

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
  team, to the AI model that does triage and to the session that fixes it.
- **Limit people yourself.** All your reports share the limits of one key.

**Reports by software.** For an AI agent, or a server that notices a problem
itself, use a fixed `reporter` such as `agent:<name>` and the metadata
`"source": "agent"`, which triage sees. Without an `email` these are
anonymous, so the app has to accept that level. That opens its portal to
anonymous reports too, if the portal is on.

**Software people run themselves** cannot hold a key: whoever has the software
has the key. It sends reports [without one](#without-a-key).

## Without a key

`POST /api/v1/apps/<org>/<app>/reports`, with the two names from the address of
the app's portal page. It works while the app's portal and its "Take reports
without a key" are both on (off by default), and follows the portal's settings.
Turning them on opens the app to reports from anyone on the internet. A fix for
such a report waits for a person, unless its address was confirmed.

```bash
curl -X POST "$KAIDO_URL/api/v1/apps/acme/my-app/reports" \
  -H "content-type: application/json" \
  -H "Idempotency-Key: 5f0c2c1e-3a53-4b0e-9d0f-0b6f5f1f7a11" \
  -d '{"text":"Sync fails after the update. Version 2.3.1","email":"sam@example.org"}'
```

| Field   | Required           |                                                |
| ------- | ------------------ | ---------------------------------------------- |
| `text`  | yes                | 10 to 10,000 characters, with your app version |
| `email` | if the app says so | Their address                                  |
| `logs`  | no                 | [Log files](#log-files), as with a key         |

No other field is taken: nothing here can vouch for a person or answer an issue.
Whether an address is needed is up to the app's settings. Offer the field, and
ask for it when the answer is a 400 with `"field": "email"`. An app that asks for
no address ignores one.

Answer (201): `{ "outcome", "issue" }`, and `mailed` with `confirm_email`.

| `outcome`       | `issue` | What to tell the person                                              |
| --------------- | ------- | -------------------------------------------------------------------- |
| `received`      | number  | The team has the report.                                             |
| `confirm_email` | `null`  | Open the link we mailed you, **or the team may not get the report.** |

The link works for 48 hours and opens a page of Kaido, so your app has nothing
to do for it and is not told. Later, the person can sign in at `/sign-in` with
the address and have a new link mailed. The answer is the same for every
address, also for one that is blocked: only the link tells its owner. If
`mailed` is `false`, the mail could not be sent. Sending the same report again
with the same `Idempotency-Key` mails a new link, and answers `received` once a
link was used. Without an address, a second try may come from another network.

Errors are problem documents as above: 400, 403 (not accepted, or the network is
blocked), 404 (no such app, or it takes no reports without a key), 409, 413, 415
(send `application/json`), 429 and 5xx. `detail` can be shown to the person. On a
404, link to nothing: the portal page may be closed too.

**Limits:** in 10 minutes, tries included, 5 reports per network (an IPv4 address
or an IPv6 /64), 30 per app and 100 for the whole install, apart from the
portal's form; and 5 mails an hour per email address. A 429 says in
`Retry-After` how long to wait at least.

The rules for a client above hold here too, but for those about the key. Send
from your software's server part: a browser on another site is refused.
Show people what you send before you send it, and send only when they ask to.

## Webhooks

Set a URL in the app's settings. Each notice is a `POST` with
`x-kaido-timestamp` (seconds) and `x-kaido-signature`:
`sha256=` + HMAC-SHA256 of `<timestamp>.<raw body>` with the app's signing
secret. Reject old timestamps. Non-2xx answers are retried; dedupe on `id`.
The URL must be public.

With the portal on, `issue.url` is the private link to the issue's status page.
Whoever has it can open the page, so show it only to the reporter the notice is
about.
