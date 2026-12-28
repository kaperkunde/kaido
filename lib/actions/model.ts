"use server"

import { getModelUsage } from "@/lib/core/actions/model"
import { callAction } from "@/lib/server/action"

export const getModelUsageAction = callAction(getModelUsage)
