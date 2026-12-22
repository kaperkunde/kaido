import { defineEnv } from "@kaperkunde/next-kit"
import { z } from "zod"

/**
 * Every variable Kaido reads, checked in one place. `.env.example` lists the
 * same names. Read lazily, so `next build` needs none of them.
 */

/** Development only: production refuses to start on these (lib/core/boot.ts). */
export const DEV_AUTH_SECRET = "kaido-development-only-auth-secret-000000"
export const DEV_SECRET_KEY = Buffer.alloc(32, 7).toString("base64")

/** The vector column's width. Shorter vectors are zero-padded. */
export const MAX_EMBEDDING_DIMENSIONS = 1024
export const DEFAULT_EMBEDDINGS_BASE_URL = "https://api.openai.com/v1"
export const DEFAULT_EMBEDDINGS_MODEL = "text-embedding-3-small"

const optional = z.string().trim().optional()

const integer = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback)

const schema = z.object({
  DATABASE_URL: z.string({ error: "is not set" }).min(1),
  KAIDO_URL: z.url().default("http://localhost:3000"),
  KAIDO_AUTH_SECRET: z.string().default(DEV_AUTH_SECRET),
  KAIDO_SECRET_KEY: z.string().default(DEV_SECRET_KEY),
  KAIDO_SETUP_TOKEN: optional,
  KAIDO_TRUSTED_PROXY_HOPS: integer(1, 1, 16),

  KAIDO_MAIL_HOST: optional,
  KAIDO_MAIL_PORT: optional,
  KAIDO_MAIL_USER: optional,
  KAIDO_MAIL_PASSWORD: optional,
  KAIDO_MAIL_FROM: optional,
  KAIDO_MAIL_REPLY_TO: optional,

  KAIDO_LLM_PROVIDER: z.enum(["anthropic", "openai-compatible"]).optional(),
  KAIDO_LLM_BASE_URL: optional,
  KAIDO_LLM_API_KEY: optional,
  KAIDO_LLM_MODEL: optional,
  /** JSON object of extra request headers. */
  KAIDO_LLM_HEADERS: optional,

  KAIDO_EMBEDDINGS_PROVIDER: z
    .enum(["openai-compatible", "fake"])
    .default("openai-compatible"),
  KAIDO_EMBEDDINGS_BASE_URL: z.string().default(DEFAULT_EMBEDDINGS_BASE_URL),
  KAIDO_EMBEDDINGS_API_KEY: optional,
  KAIDO_EMBEDDINGS_MODEL: z.string().default(DEFAULT_EMBEDDINGS_MODEL),
  KAIDO_EMBEDDINGS_DIMENSIONS: integer(
    MAX_EMBEDDING_DIMENSIONS,
    1,
    MAX_EMBEDDING_DIMENSIONS,
  ),
  /** JSON object of extra request headers. */
  KAIDO_EMBEDDINGS_HEADERS: optional,
  KAIDO_EMBEDDINGS_RPM: z.coerce.number().int().min(1).optional(),

  /** "kaperkunde": render @kaperkunde/legal-docs instead of linking out. */
  KAIDO_LEGAL: z.enum(["links", "kaperkunde"]).default("links"),

  KAIDO_FIXER_MCP_URL: optional,
  KAIDO_FIXER_MCP_TOKEN: optional,

  KAIDO_SCHEDULER: z.enum(["on", "off"]).default("on"),
})

export type Env = z.output<typeof schema>

export const ENV_NAMES = Object.keys(schema.shape) as (keyof Env)[]

/** An empty value counts as unset, as compose files pass them. */
export function readEnv(
  source: Record<string, string | undefined> = process.env,
): Env {
  const cleaned = Object.fromEntries(
    ENV_NAMES.map((name) => [name, source[name]?.trim() || undefined]),
  )
  return defineEnv(schema, cleaned)
}

let cached: Env | undefined

export function env(): Env {
  return (cached ??= readEnv())
}

/** Tests: read the environment again after changing it. */
export function resetEnv(): void {
  cached = undefined
}
