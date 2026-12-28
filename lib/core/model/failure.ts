import type { ModelTrouble } from "@/lib/generated/prisma/client"
import { MODEL } from "@/lib/strings/model"

/** Why the model could not be asked, without anything it or a report said. */
export class ModelError extends Error {
  constructor(
    readonly reason: ModelTrouble,
    readonly status: number | null = null,
    /** Without an HTTP status: the class of the error. */
    kind?: string,
  ) {
    // Safe to log: the reason, with the status or the class.
    super(
      `${reason} (${status ? `HTTP ${status}` : (kind ?? "not asked again")})`,
    )
    this.name = "ModelError"
  }

  /** One plain sentence for a person, with what to do. */
  get sentence(): string {
    return MODEL.trouble[this.reason]
  }

  /** No room now, which is no fault of the question. 529: overloaded. */
  get noRoom(): boolean {
    return (
      this.reason === "budget" || this.reason === "rate" || this.status === 529
    )
  }
}

type Thrown = {
  name?: string
  message?: string
  statusCode?: number
  responseBody?: string
  lastError?: unknown
}

/** Some providers answer 400 or 403 where there is no credit left. */
const NO_CREDIT =
  /insufficient_quota|credit balance|(insufficient|not enough|out of|no) (credit|funds|balance|quota)|exceeded your [\w ]*quota|usage limit|billing|spending limit|key limit exceeded|budget[\w ]*exceeded|exceeded[\w ]*budget/i
/** With 400, "budget" alone can be a setting of the request. */
const BUDGET = /\bbudget\b/i
/** With 429 "quota" and "billing" can mean a limit per minute. */
const NO_CREDIT_429 =
  /insufficient_quota|budget_exceeded|credit balance|(insufficient|out of|no) (credit|funds|balance)|\bbudget\b/i
/** A provider can repeat the question in its message: only the start is read. */
const READ_MAX = 300

/** The code or type a provider gives next to its message. */
function codeOf(body: string | undefined): string {
  try {
    const { error } = JSON.parse(body ?? "") as {
      error?: { code?: unknown; type?: unknown }
    }
    return `${String(error?.code)} ${String(error?.type)}`
  } catch {
    return ""
  }
}

/** Reads what a call threw. */
export function modelError(error: unknown): ModelError {
  if (error instanceof ModelError) return error
  const thrown = Object(error) as Thrown
  if (thrown.name === "AI_RetryError" && thrown.lastError) {
    return modelError(thrown.lastError)
  }
  const kind = error instanceof Error ? error.name : "error"
  if (thrown.name !== "AI_APICallError") {
    const silent = kind === "TimeoutError" || kind === "AbortError"
    return new ModelError(silent ? "outage" : "refused", null, kind)
  }
  const status = thrown.statusCode
  if (!status) return new ModelError("outage", null, "no answer")
  const said = `${codeOf(thrown.responseBody)} ${(thrown.message ?? "").slice(0, READ_MAX)}`
  if (status === 402) return new ModelError("budget", status)
  if (status === 429) {
    return new ModelError(NO_CREDIT_429.test(said) ? "budget" : "rate", status)
  }
  if (
    ((status === 400 || status === 403) && NO_CREDIT.test(said)) ||
    (status === 403 && BUDGET.test(said))
  ) {
    return new ModelError("budget", status)
  }
  if (status === 401 || status === 403) return new ModelError("key", status)
  return new ModelError(
    status >= 500 || status === 408 ? "outage" : "refused",
    status,
  )
}

/** For the log: never a message that may carry report text or a key. */
export const safeWords = (error: unknown): string =>
  error instanceof ModelError
    ? error.message
    : error instanceof Error
      ? error.name
      : "error"
