import { discoveryRoute } from "@kaperkunde/auth/preset"

import { getAuth } from "@/lib/server/auth"

/** OAuth discovery, answered by the authorization server. */
export const { GET, OPTIONS } = discoveryRoute((request) =>
  getAuth().handler(request),
)
