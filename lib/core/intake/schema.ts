import { z } from "zod"

/**
 * The intake API's request and response. The route validates with these and
 * the OpenAPI document is made from them (openapi.ts).
 */

export const MAX_TEXT_CHARS = 10_000
export const MAX_METADATA_KEYS = 20

/** A header, not a field: an older Kaido refuses a field it does not know. */
export const SEND_KEY_HEADER = "Idempotency-Key"
export const MAX_SEND_KEY_CHARS = 200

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
})
export type ReportResponse = z.infer<typeof reportResponseSchema>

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
