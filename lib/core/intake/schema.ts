import { z } from "zod"

import { publicStrings } from "@/lib/strings/public"

import {
  bytesOf,
  LOG_NAME_MAX,
  LOGS_KEPT_DAYS,
  LOGS_MAX,
  LOGS_MAX_BYTES,
} from "./log-limits"

/**
 * The intake API's request and response. The route validates with these and
 * the OpenAPI document is made from them (openapi.ts).
 */

export const MAX_TEXT_CHARS = 10_000
export const MAX_METADATA_KEYS = 20

/** A header, not a field: an older Kaido refuses a field it does not know. */
export const SEND_KEY_HEADER = "Idempotency-Key"
export const MAX_SEND_KEY_CHARS = 200

const logsSchema = z
  .array(
    z.strictObject({
      name: z
        .string()
        .trim()
        .min(1)
        .max(LOG_NAME_MAX)
        .describe("The file's name, for example app.log."),
      text: z
        .string()
        .max(LOGS_MAX_BYTES)
        .describe("What is in it, as plain text."),
    }),
  )
  .max(LOGS_MAX)
  .refine(
    (logs) =>
      logs.reduce((sum, { text }) => sum + bytesOf(text), 0) <= LOGS_MAX_BYTES,
    { message: "The log files are too large: at most 1 MiB together." },
  )
  .optional()
  .describe(
    `Log files, as text: at most ${LOGS_MAX}, and 1 MiB together in UTF-8. Only the team and the session that fixes it can read them, for ${LOGS_KEPT_DAYS} days.`,
  )

export const reportRequestSchema = z.strictObject({
  reporter: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe("Your app's stable id for the person, for example a user id."),
  email: z
    .email()
    .max(320)
    .optional()
    .describe("Their address, if you have it."),
  emailTrusted: z
    .boolean()
    .optional()
    .describe("True when your app has confirmed that the address is theirs."),
  reporterTrusted: z
    .boolean()
    .optional()
    .describe(
      "True when the signed-in account is one your team trusts: what it asks for is always fixed. Counts only for a new report of up to 8,000 characters, with a key an admin allowed to say so.",
    ),
  text: z
    .string()
    .trim()
    .min(1)
    .max(MAX_TEXT_CHARS)
    .describe("What they wrote, as plain text."),
  issueId: z
    .number()
    .int()
    .min(1)
    .max(2_147_483_647)
    .optional()
    .describe("The issue number this answers. Leave out for a new report."),
  metadata: z
    .record(
      z.string().max(100),
      z.union([z.string().max(500), z.number(), z.boolean(), z.null()]),
    )
    .refine((value) => Object.keys(value).length <= MAX_METADATA_KEYS, {
      message: `At most ${MAX_METADATA_KEYS} metadata keys.`,
    })
    .optional()
    .describe(
      `Context such as the app version or page. At most ${MAX_METADATA_KEYS} keys.`,
    ),
  logs: logsSchema,
})
export type ReportRequest = z.infer<typeof reportRequestSchema>

export const reportResponseSchema = z.object({
  id: z.string().describe("The stored report."),
  issue: z.number().int().describe("The issue number it is on."),
  outcome: z
    .enum(["new", "merged", "maybe_duplicate", "reply"])
    .describe(
      "new: a new issue. merged: added to an existing one. maybe_duplicate: a new issue that looks like another. reply: added as an answer.",
    ),
  trusted: z
    .boolean()
    .optional()
    .describe(
      "Only when reporterTrusted was sent as true: whether it counted. If false, the report was handled like any other.",
    ),
  logs: z
    .number()
    .int()
    .optional()
    .describe(
      "Only when logs were sent: how many are stored. Empty ones are not, and none are while the app has too many.",
    ),
})
export type ReportResponse = z.infer<typeof reportResponseSchema>

/** Without a key: what the portal's form asks, as anybody can send it. */
export const keylessRequestSchema = z.strictObject({
  text: z
    .string()
    .trim()
    .min(10, publicStrings.errors.textShort)
    .max(MAX_TEXT_CHARS, publicStrings.errors.textLong)
    .describe(
      "What they wrote, as plain text, with what helps such as your app's version.",
    ),
  email: z
    .string()
    .trim()
    .pipe(z.email(publicStrings.errors.emailBad).max(254))
    .optional()
    .describe(
      "Their address. Some apps need one: the answer is then a 400 with the field email. An app that asks for none ignores it.",
    ),
  logs: logsSchema,
})

export const keylessResponseSchema = z.object({
  outcome: z
    .enum(["received", "confirm_email"])
    .describe(
      "received: the team has it. confirm_email: a link was mailed to the address, and they should open it within 48 hours.",
    ),
  issue: z
    .number()
    .int()
    .nullable()
    .describe(
      "With received, the issue number it is on. With confirm_email always null: the team may get the report only once the link is used.",
    ),
  mailed: z
    .boolean()
    .optional()
    .describe(
      "Only with confirm_email. False when the mail could not be sent: send the report again with the same Idempotency-Key.",
    ),
})
export type KeylessResponse = z.infer<typeof keylessResponseSchema>

/** RFC 9457. */
export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  code: z.string(),
  field: z.string().optional(),
})
export type Problem = z.infer<typeof problemSchema>
