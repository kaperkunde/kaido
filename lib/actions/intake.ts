"use server"

import {
  blockReporter,
  clearReporterFlag,
  getEmbeddingsStatus,
  getIntakeStats,
  getReporter,
  listReporters,
  reembedAll,
  sendTestReport,
  unblockReporter,
} from "@/lib/core/actions/intake"
import { callAction, formAction } from "@/lib/server/action"

const text = (formData: FormData, name: string) =>
  String(formData.get(name) ?? "")

export const listReportersAction = callAction(listReporters)
export const getReporterAction = callAction(getReporter)
export const blockReporterAction = callAction(blockReporter)
export const unblockReporterAction = callAction(unblockReporter)
export const clearReporterFlagAction = callAction(clearReporterFlag)
export const getEmbeddingsStatusAction = callAction(getEmbeddingsStatus)
export const reembedAllAction = callAction(reembedAll)
export const getIntakeStatsAction = callAction(getIntakeStats)
export const sendTestReportAction = formAction(sendTestReport, (formData) => ({
  app: text(formData, "app"),
  text: text(formData, "text"),
  reporter: text(formData, "reporter") || undefined,
}))
