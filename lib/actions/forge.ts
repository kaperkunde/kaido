"use server"

import {
  addRepository,
  checkGithubApp,
  checkRepositoryAccess,
  checkWorkflowPermission,
  connectForge,
  disconnectForge,
  linkRepository,
  listAvailableRepositories,
  listForgeConnections,
  listRepositories,
  pushIssueToForge,
  removeRepository,
  setForgeSync,
  syncForgeNow,
  unlinkRepository,
} from "@/lib/core/actions/forge"
import { callAction } from "@/lib/server/action"

export const listForgeConnectionsAction = callAction(listForgeConnections)
export const connectForgeAction = callAction(connectForge)
export const disconnectForgeAction = callAction(disconnectForge)
export const listRepositoriesAction = callAction(listRepositories)
export const listAvailableRepositoriesAction = callAction(
  listAvailableRepositories,
)
export const addRepositoryAction = callAction(addRepository)
export const removeRepositoryAction = callAction(removeRepository)
export const linkRepositoryAction = callAction(linkRepository)
export const unlinkRepositoryAction = callAction(unlinkRepository)
export const checkRepositoryAccessAction = callAction(checkRepositoryAccess)
export const checkGithubAppAction = callAction(checkGithubApp)
export const checkWorkflowPermissionAction = callAction(checkWorkflowPermission)
export const setForgeSyncAction = callAction(setForgeSync)
export const syncForgeNowAction = callAction(syncForgeNow)
export const pushIssueToForgeAction = callAction(pushIssueToForge)
