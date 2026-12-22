import { randomBytes } from "node:crypto"

import { safeEqual } from "@kaperkunde/security"

import type { Db } from "@/lib/db"
import { env } from "@/lib/env"

/** The first admin. Guarded by KAIDO_SETUP_TOKEN, or one made up at boot. */

const key = Symbol.for("kaido.setupToken")
const holder = globalThis as unknown as { [key]?: string }

export function setupToken(): string {
  return (
    env().KAIDO_SETUP_TOKEN ??
    (holder[key] ??= randomBytes(18).toString("base64url"))
  )
}

export function setupTokenMatches(given: string): boolean {
  return given.length > 0 && safeEqual(given, setupToken())
}

export async function needsSetup(db: Db): Promise<boolean> {
  return (await db.user.count()) === 0
}
