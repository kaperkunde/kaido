"use server"

import { listRuleChanges, undoRules } from "@/lib/core/actions/rules"
import { callAction } from "@/lib/server/action"

export const listRuleChangesAction = callAction(listRuleChanges)
export const undoRuleChangeAction = callAction(undoRules)
