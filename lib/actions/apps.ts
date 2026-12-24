"use server"

import {
  listApps,
  getApp,
  createApp,
  updateAppSettings,
  removeApp,
  restoreApp,
  rotateWebhookSecret,
  sendTestWebhook,
  listApiKeys,
  createApiKey,
  revokeApiKey,
  untrustApiKey,
  getIntegrationInstructions,
} from "@/lib/core/actions/apps"
import { callAction } from "@/lib/server/action"

export const listAppsAction = callAction(listApps)
export const getAppAction = callAction(getApp)
export const createAppAction = callAction(createApp)
export const updateAppSettingsAction = callAction(updateAppSettings)
export const removeAppAction = callAction(removeApp)
export const restoreAppAction = callAction(restoreApp)
export const rotateWebhookSecretAction = callAction(rotateWebhookSecret)
export const sendTestWebhookAction = callAction(sendTestWebhook)
export const listApiKeysAction = callAction(listApiKeys)
export const createApiKeyAction = callAction(createApiKey)
export const revokeApiKeyAction = callAction(revokeApiKey)
export const untrustApiKeyAction = callAction(untrustApiKey)
export const getIntegrationInstructionsAction = callAction(
  getIntegrationInstructions,
)
