"use server"

import {
  checkRepositoryAccess,
  connectForge,
  disconnectForge,
  linkRepository,
  listForgeConnections,
  listRepositories,
  pushIssueToForge,
  setForgeSync,
  syncForgeNow,
  unlinkRepository,
} from "@/lib/core/actions/forge"
import { callAction } from "@/lib/server/action"

export const listForgeConnectionsAction = callAction(listForgeConnections)
export const connectForgeAction = callAction(connectForge)
export const disconnectForgeAction = callAction(disconnectForge)
export const listRepositoriesAction = callAction(listRepositories)
export const linkRepositoryAction = callAction(linkRepository)
export const unlinkRepositoryAction = callAction(unlinkRepository)
export const checkRepositoryAccessAction = callAction(checkRepositoryAccess)
export const setForgeSyncAction = callAction(setForgeSync)
export const syncForgeNowAction = callAction(syncForgeNow)
export const pushIssueToForgeAction = callAction(pushIssueToForge)
