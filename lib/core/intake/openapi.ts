import { z } from "zod"

import { paths, siteUrl } from "@/lib/core/urls"

import {
  keylessRequestSchema,
  keylessResponseSchema,
  MAX_SEND_KEY_CHARS,
  problemSchema,
  reportRequestSchema,
  reportResponseSchema,
  SEND_KEY_HEADER,
} from "./schema"

/** The OpenAPI 3.1 description of the intake API, from its schemas. */

const json = (schema: z.ZodType, io: "input" | "output") => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io })
  return rest
}

const content = (ref: string, type = "application/json") => ({
  [type]: { schema: { $ref: `#/components/schemas/${ref}` } },
})

const problem = (description: string, headers?: object) => ({
  description,
  ...(headers ? { headers } : {}),
  content: content("Problem", "application/problem+json"),
})

const sendKeyHeader = {
  name: SEND_KEY_HEADER,
  in: "header",
  description:
    "Your own name for this one report, the same each time you send it again: it is stored once and answered as the first time.",
  schema: { type: "string", minLength: 1, maxLength: MAX_SEND_KEY_CHARS },
}

const tooMany = problem("Too many requests.", {
  "Retry-After": {
    description: "Seconds to wait.",
    schema: { type: "integer" },
  },
})

const slug = (name: string, description: string) => ({
  name,
  in: "path",
  required: true,
  description,
  schema: { type: "string" },
})

export function openApiDocument() {
  return {
    openapi: "3.1.0",
    info: {
      title: "Kaido intake API",
      version: "1",
      description:
        "Send your app's feedback and bug reports to Kaido. Call it from your server: the key is a secret. Software that people run themselves uses the address without a key.",
    },
    servers: [{ url: siteUrl() }],
    security: [{ apiKey: [] }],
    paths: {
      [paths.apiReports()]: {
        post: {
          operationId: "createReport",
          summary: "Send a report, or a reply on an issue",
          description:
            "Limits per minute: 60 per key, 20 per reporter, 120 per address.",
          parameters: [sendKeyHeader],
          requestBody: {
            required: true,
            content: content("ReportRequest"),
          },
          responses: {
            "201": {
              description: "Stored.",
              content: content("ReportResponse"),
            },
            "400": problem("The request is not valid."),
            "401": problem("The key is missing, wrong or revoked."),
            "403": problem(
              "The app does not accept this trust level, or the reporter is blocked.",
            ),
            "404": problem("The app has no issue with that number."),
            "409": problem(
              "The Idempotency-Key was used for another report of the app.",
            ),
            "413": problem("The request is too large."),
            "429": tooMany,
            "500": problem("Something failed. Send the report again."),
          },
        },
      },
      [paths.apiAppReports("{org}", "{app}")]: {
        post: {
          operationId: "createReportWithoutKey",
          summary: "Send a report without a key",
          description:
            "For software that people run themselves. Works while the app's portal is on and takes reports without a key, by the portal's rules. Limits: 5 reports in 10 minutes per network (an IPv6 /64), 30 per app and 100 for the whole install, and 5 mails an hour per email address.",
          security: [],
          parameters: [
            slug("org", "The organization, as in the portal's address."),
            slug("app", "The app, as in the portal's address."),
            sendKeyHeader,
          ],
          requestBody: {
            required: true,
            content: content("KeylessReportRequest"),
          },
          responses: {
            "201": {
              description:
                "Stored. With the outcome confirm_email, tell them to open the link in their mail.",
              content: content("KeylessReportResponse"),
            },
            "400": problem(
              "The request is not valid, or the app needs an email address.",
            ),
            "403": problem(
              "The app does not accept such a report, or the sender's network is blocked. A blocked email address is not told here.",
            ),
            "404": problem(
              "No such app, or it takes no reports without a key.",
            ),
            "409": problem(
              "The Idempotency-Key was used for another report of the app.",
            ),
            "413": problem("The request is too large."),
            "415": problem("The content type is not application/json."),
            "429": tooMany,
            "500": problem("Something failed. Send the report again."),
          },
        },
      },
    },
    components: {
      securitySchemes: {
        apiKey: {
          type: "http",
          scheme: "bearer",
          description: "An app's intake key (kd_live_…).",
        },
      },
      schemas: {
        ReportRequest: json(reportRequestSchema, "input"),
        ReportResponse: json(reportResponseSchema, "output"),
        KeylessReportRequest: json(keylessRequestSchema, "input"),
        KeylessReportResponse: json(keylessResponseSchema, "output"),
        Problem: json(problemSchema, "output"),
      },
    },
  }
}
