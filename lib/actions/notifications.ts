"use server"

import {
  getNotificationSettings,
  updateNotificationSettings,
} from "@/lib/core/actions/notifications"
import { callAction } from "@/lib/server/action"

export const getNotificationSettingsAction = callAction(getNotificationSettings)
export const updateNotificationSettingsAction = callAction(
  updateNotificationSettings,
)
