"use server"

import {
  listApps,
  getApp,
  createApp,
  updateAppSettings,
  rotateWebhookSecret,
  sendTestWebhook,
  listApiKeys,
  createApiKey,
  revokeApiKey,
  getIntegrationInstructions,
} from "@/lib/core/actions/apps"
import { callAction } from "@/lib/server/action"

export const listAppsAction = callAction(listApps)
export const getAppAction = callAction(getApp)
export const createAppAction = callAction(createApp)
export const updateAppSettingsAction = callAction(updateAppSettings)
export const rotateWebhookSecretAction = callAction(rotateWebhookSecret)
export const sendTestWebhookAction = callAction(sendTestWebhook)
export const listApiKeysAction = callAction(listApiKeys)
export const createApiKeyAction = callAction(createApiKey)
export const revokeApiKeyAction = callAction(revokeApiKey)
export const getIntegrationInstructionsAction = callAction(
  getIntegrationInstructions,
)
