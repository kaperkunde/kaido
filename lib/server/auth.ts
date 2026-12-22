import "server-only"

import { nextCookies } from "better-auth/next-js"

import { createAuth, type Auth } from "@/lib/core/auth"
import { getDb } from "@/lib/db"

let auth: Auth | undefined

export function getAuth(): Auth {
  // nextCookies must stay last: it sets the cookies of auth.api calls.
  return (auth ??= createAuth(getDb(), { extraPlugins: [nextCookies()] }))
}
