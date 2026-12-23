"use server"

import {
  createOutageKey,
  getOutageSettings,
  revokeOutageKey,
  setOutageMonitor,
} from "@/lib/core/actions/outages"
import { callAction } from "@/lib/server/action"

export const getOutageSettingsAction = callAction(getOutageSettings)
export const createOutageKeyAction = callAction(createOutageKey)
export const revokeOutageKeyAction = callAction(revokeOutageKey)
export const setOutageMonitorAction = callAction(setOutageMonitor)
