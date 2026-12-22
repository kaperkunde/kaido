"use server"

import { listOrganizations } from "@/lib/core/actions/orgs"
import { callAction } from "@/lib/server/action"

// TODO(seam:admin): one export per action in lib/core/actions/orgs.ts.
export const listOrganizationsAction = callAction(listOrganizations)
