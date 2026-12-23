"use server"

import { mainBranches } from "@/lib/core/actions/main"
import { callAction } from "@/lib/server/action"

export const listMainBranchesAction = callAction(mainBranches)
