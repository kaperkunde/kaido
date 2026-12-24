# Outages from Uptime Kuma

[Uptime Kuma](https://github.com/louislam/uptime-kuma) can tell Kaido when a
service goes down. One webhook, set up once, covers every monitor.

## Set it up

1. In Kaido, open **Settings > Outages** and create a key. Copy the header it
   shows: you see it once. The key reports outages to this organization and can
   do nothing else.
2. In Uptime Kuma, open **Settings > Notifications > Setup Notification**:

   | Setting            | Value                                           |
   | ------------------ | ----------------------------------------------- |
   | Notification Type  | Webhook                                         |
   | Post URL           | `https://support.example.org/api/v1/outages`    |
   | Method             | POST                                            |
   | Request Body       | Preset - application/json                       |
   | Additional Headers | on, `{ "Authorization": "Bearer kd_outage_…" }` |

   Labels differ a little between versions.

3. Turn on **Default enabled**, for monitors you add later, and **Apply on all
   existing monitors**.
4. Press **Test**. It should succeed. It makes no issue.

Keep a second notification, such as email, on every monitor. Kaido cannot report
its own outage, and what Uptime Kuma sends while Kaido is down is lost. If that
was a recovery, the issue stays open: close it yourself.

## What happens

- **Down for 3 minutes:** an issue, with what is down, since when and the
  message. A service that is back by then makes none, so a restart for a new
  version is quiet. The issue comes at the next full minute of Kaido's
  scheduler.
- **Several within 2 minutes:** one issue that names them all.
- **Up again:** a comment with how long it was down. When everything the issue
  names is up, it closes as recovered. It stays open if a fix is under way or
  waits for your answer.
- **Down again within 7 days:** the same issue is reopened and says how often.
- **Push monitors**, for backups or usage: the same. There "down" means that no
  sign came in time.

Kaido shows addresses without their query string and without a sign-in. An
outage is never shown on the portal and is not copied to your repository by
itself.

## Which app

A monitor is listed under **Settings > Outages** from its first report. If its
name or host contains the name of just one app, it belongs to that app. Else the
AI issue reviewer decides when there is an issue, or asks you, and the answer
holds from then on. An issue that names several monitors goes to the app most of
them belong to. You can change the app of a monitor, or ignore it.

The monitors of an archived app make no issues until you bring the app back or
give them another one.

## More than one, or a new key

Each Uptime Kuma needs a key of its own, because their monitors have the same
numbers. To replace a key, revoke the old one first and then put the new one in
Uptime Kuma: its monitors keep their apps and open issues.
