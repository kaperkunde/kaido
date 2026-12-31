import type { ModelTrouble } from "@/lib/generated/prisma/client"

import type { ModelPurpose } from "@/lib/core/model/usage"

/** The install's AI model: why it cannot be asked, and what it was used for. */
export const MODEL = {
  /** One sentence each: what is wrong, and what to do. */
  trouble: {
    budget:
      "The AI model’s budget or credit is used up: raise it with the provider, and Kaido goes on within about an hour.",
    key: "The AI model does not accept Kaido’s key: check KAIDO_LLM_API_KEY and what the key may use, then restart Kaido.",
    rate: "The AI model gets more requests than it allows: Kaido tries again later, and if this lasts, raise the limit with the provider.",
    outage:
      "The AI model does not answer: Kaido tries again later, and if this lasts, check the provider’s status page and KAIDO_LLM_BASE_URL.",
    refused:
      "The AI model turned the request down: check KAIDO_LLM_MODEL and KAIDO_LLM_BASE_URL.",
  } satisfies Record<ModelTrouble, string>,
  stopped: "Triage has stopped.",
  since: "Since",
  works: "No problem is known.",
  mail: {
    subject: "Kaido’s triage has stopped",
    waits:
      "New issues wait until the AI model answers again. You get this message once, not for each issue.",
    withoutTriage: {
      subject: "Kaido’s AI model cannot be asked",
      waits:
        "Sessions still triage what trusted people report. Reports from others and opinions on pull requests wait until the AI model answers again. You get this message once.",
    },
    open: "Open issues",
    reason: "You are an admin of this Kaido.",
  },
  tab: "AI model",
  title: "AI model",
  lead: "Used for triage and for opinions on pull requests, in all organizations together. The fixer runs at its own session providers and is not counted here.",
  state: "State",
  month: (month: string) =>
    `Used in ${new Intl.DateTimeFormat("en-GB", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${month}-01T00:00:00Z`))}`,
  none: "Not used yet this month",
  columns: {
    purpose: "Used for",
    calls: "Calls",
    input: "Tokens in",
    output: "Tokens out",
  },
  purposes: {
    review: "Triage",
    "pull-opinion": "Pull request opinions",
    workflow: "Judging workflow changes",
    card: "Preparing questions for you",
    chat: "Answering in a chat",
    route: "Choosing an issue’s app",
    check: "Checking whether the model works",
  } satisfies Record<ModelPurpose, string>,
  total: "Total",
}
