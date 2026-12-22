import { NotPublicError, publicFetch } from "@kaperkunde/security/net"

import {
  SIGNATURE_HEADER,
  signWithTimestamp,
  TIMESTAMP_HEADER,
} from "@/lib/core/security/hmac"
import { secretBox } from "@/lib/core/security/secrets"
import type { Db } from "@/lib/db"
import type { App } from "@/lib/generated/prisma/client"

export type Delivery = {
  delivered: boolean
  status: number | null
  /** Plain words, safe to show: never the answer's body or an address. */
  error: string | null
}

/**
 * One signed POST to an app's webhook, recorded as its last delivery. The
 * signature covers `<timestamp>.<body>`. Redirects are not followed.
 */
export async function deliverWebhook(
  db: Db,
  app: Pick<App, "id" | "webhookUrl" | "webhookSecretBox">,
  payload: { event: string } & Record<string, unknown>,
  now = new Date(),
): Promise<Delivery> {
  let delivery: Delivery
  if (!app.webhookUrl || !app.webhookSecretBox) {
    return { delivered: false, status: null, error: "No webhook URL is set." }
  }
  const body = JSON.stringify(payload)
  try {
    const secret = secretBox(`app-webhook:${app.id}`).open(app.webhookSecretBox)
    const { timestamp, signature } = signWithTimestamp(secret, body, now)
    const response = await publicFetch(app.webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [TIMESTAMP_HEADER]: timestamp,
        [SIGNATURE_HEADER]: signature,
      },
      body,
      timeoutMs: 10_000,
    })
    await response.body?.cancel()
    delivery = {
      delivered: response.ok,
      status: response.status,
      error: response.ok ? null : `The URL answered ${response.status}.`,
    }
  } catch (error) {
    delivery = {
      delivered: false,
      status: null,
      error:
        error instanceof NotPublicError
          ? "That address is not public."
          : "Could not reach the URL.",
    }
  }
  const row = {
    ok: delivery.delivered,
    status: delivery.status,
    error: delivery.error,
    event: payload.event,
    deliveredAt: now,
  }
  await db.webhookDelivery.upsert({
    where: { appId: app.id },
    create: { appId: app.id, ...row },
    update: row,
  })
  return delivery
}
