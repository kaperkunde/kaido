import { ok } from "@kaperkunde/next-kit"
import { z } from "zod"

import { ADMIN_EVENTS } from "@/lib/core/admin-mail/events"
import {
  changeMailSettings,
  mailSettings,
} from "@/lib/core/admin-mail/settings"
import { defineAction, type AnyAction } from "@/lib/core/contracts/action"
import { isTimeZone } from "@/lib/core/review/schedule"

/** An admin's own mail. There is no way to change another one's. */

const event = z.enum(ADMIN_EVENTS)

export const getNotificationSettings = defineAction({
  name: "get_notification_settings",
  title: "Get your notification settings",
  description:
    "Use this when the person wants to know what mail they get from Kaido: the daily summary, and which events as they happen.",
  kind: "read",
  input: z.object({}),
  output: z.object({
    daily: z
      .object({
        on: z.boolean(),
        time: z.string().describe("HH:MM."),
        timezone: z.string(),
      })
      .describe("One mail a day about every organization."),
    events: z
      .array(z.object({ event, on: z.boolean() }))
      .describe("Those that are on are mailed as they happen."),
    lastFailed: z
      .boolean()
      .describe("The last mail to them could not be sent so far."),
  }),
  async run({ db, admin }) {
    return ok(await mailSettings(db, admin.id))
  },
})

export const updateNotificationSettings = defineAction({
  name: "update_notification_settings",
  title: "Update your notification settings",
  description:
    "Use this when the person wants other mail from Kaido: the daily summary on, off or at another time, or a mail when some event happens. It changes only theirs. What is left out stays as it is.",
  kind: "write",
  idempotent: true,
  input: z.object({
    daily: z.boolean().optional().describe("Whether the daily summary is on."),
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM.")
      .optional()
      .describe("When the daily summary comes, HH:MM."),
    timezone: z
      .string()
      .max(100)
      .refine(isTimeZone, "That is not a time zone, e.g. Europe/Amsterdam.")
      .optional()
      .describe("An IANA time zone, for `time`."),
    turnOn: z
      .array(event)
      .optional()
      .describe("Events to mail as they happen, from now on."),
    turnOff: z.array(event).optional().describe("Events to stop mailing."),
  }),
  output: z.object({ done: z.boolean() }),
  async run({ db, admin, now }, input) {
    await changeMailSettings(db, admin.id, input, now)
    return ok({ done: true })
  },
})

export const actions: AnyAction[] = [
  getNotificationSettings,
  updateNotificationSettings,
]
