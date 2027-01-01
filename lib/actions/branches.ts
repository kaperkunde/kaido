"use server"

import * as branches from "@/lib/core/actions/branches"
import { callAction } from "@/lib/server/action"

export const listLeftBranchesAction = callAction(branches.leftBranches)
export const openBranchPullAction = callAction(branches.openBranchPull)
export const leaveBranchAction = callAction(branches.leaveBranch)
