"use server"

import {
  listIssues,
  exportIssuesCsv,
  getIssue,
  getReportLog,
  listReviewQueue,
  approveSuggestion,
  setVerdict,
  closeIssue,
  reopenClosedIssue,
  chooseIssueApp,
  refileFixerIssue,
  setIssueConfidential,
  addTeamNote,
  commentToFixer,
  setIssueTriage,
  replyToAll,
  addIssueWatcher,
  runReviewer,
  reviewOneIssue,
  getRules,
  updateOrgRules,
  updateAppRules,
  setAlwaysReviewFixes,
  getReviewSchedule,
  updateReviewSchedule,
  setFixFindings,
  setAskUntrusted,
  setReviewOnArrival,
  setNextReview,
  listReviewRuns,
  listTriageSessions,
  getOverview,
} from "@/lib/core/actions/review"
import { callAction } from "@/lib/server/action"

export const listIssuesAction = callAction(listIssues)
export const exportIssuesCsvAction = callAction(exportIssuesCsv)
export const getIssueAction = callAction(getIssue)
export const getReportLogAction = callAction(getReportLog)
export const listReviewQueueAction = callAction(listReviewQueue)
export const approveReviewAction = callAction(approveSuggestion)
export const setVerdictAction = callAction(setVerdict)
export const closeIssueAction = callAction(closeIssue)
export const reopenIssueAction = callAction(reopenClosedIssue)
export const setIssueAppAction = callAction(chooseIssueApp)
export const refileFixerIssueAction = callAction(refileFixerIssue)
export const setIssueConfidentialAction = callAction(setIssueConfidential)
export const addNoteAction = callAction(addTeamNote)
export const setIssueTriageAction = callAction(setIssueTriage)
export const commentToFixerAction = callAction(commentToFixer)
export const replyToWatchersAction = callAction(replyToAll)
export const addWatcherAction = callAction(addIssueWatcher)
export const runReviewerAction = callAction(runReviewer)
export const reviewIssueAction = callAction(reviewOneIssue)
export const getRulesAction = callAction(getRules)
export const updateOrgRulesAction = callAction(updateOrgRules)
export const updateAppRulesAction = callAction(updateAppRules)
export const setAlwaysReviewFixesAction = callAction(setAlwaysReviewFixes)
export const setFixFindingsAction = callAction(setFixFindings)
export const setAskUntrustedAction = callAction(setAskUntrusted)
export const getReviewScheduleAction = callAction(getReviewSchedule)
export const updateReviewScheduleAction = callAction(updateReviewSchedule)
export const setReviewOnArrivalAction = callAction(setReviewOnArrival)
export const setNextReviewAction = callAction(setNextReview)
export const listReviewRunsAction = callAction(listReviewRuns)
export const listTriageSessionsAction = callAction(listTriageSessions)
export const getOverviewAction = callAction(getOverview)
