import { z } from "zod"

import { paths, siteUrl } from "@/lib/core/urls"

import {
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

export function openApiDocument() {
  return {
    openapi: "3.1.0",
    info: {
      title: "Kaido intake API",
      version: "1",
      description:
        "Send your app's feedback and bug reports to Kaido. Call it from your server: the key is a secret.",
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
          parameters: [
            {
              name: SEND_KEY_HEADER,
              in: "header",
              description:
                "Your own name for this one report, the same each time you send it again: it is stored once and answered as the first time.",
              schema: {
                type: "string",
                minLength: 1,
                maxLength: MAX_SEND_KEY_CHARS,
              },
            },
          ],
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
            "429": problem("Too many requests.", {
              "Retry-After": {
                description: "Seconds to wait.",
                schema: { type: "integer" },
              },
            }),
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
        Problem: json(problemSchema, "output"),
      },
    },
  }
}
