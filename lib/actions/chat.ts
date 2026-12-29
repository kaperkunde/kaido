"use server"

import * as chat from "@/lib/core/actions/chat"
import { callAction } from "@/lib/server/action"

export const chatAction = callAction(chat.chat)
export const getChatAction = callAction(chat.getChat)
export const addCommentAction = callAction(chat.addComment)
export const postCommentAgainAction = callAction(chat.postCommentAgain)
export const moveIssueAction = callAction(chat.moveToRepository)
export const resumeIssueAction = callAction(chat.resumeHeld)
export const holdPullRequestAction = callAction(chat.holdPullRequest)
export const resumePullRequestAction = callAction(chat.resumePullRequest)
export const fixPullRequestAction = callAction(chat.fixPullRequest)
