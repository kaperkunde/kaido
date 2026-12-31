"use server"

import {
  fail,
  guarded,
  type ActionState,
  type Result,
} from "@kaperkunde/next-kit"
import { revalidatePath } from "next/cache"

import * as pcp from "@/lib/core/actions/pcp"
import { turnToolsOn } from "@/lib/core/pcp/apps"
import { allowTool, approveCall } from "@/lib/core/pcp/calls"
import { startPcp } from "@/lib/core/pcp/connection"
import { approveTools, pcpProposal } from "@/lib/core/pcp/proposals"
import { kickJobs } from "@/lib/core/runner"
import { getDb } from "@/lib/db"
import { pcpErrors } from "@/lib/strings/pcp"
import { callAction } from "@/lib/server/action"
import { fromBrowser } from "@/lib/server/browser"

export const getPcpAction = callAction(pcp.getPcp)
export const proposePcpAction = callAction(pcp.connectPcp)
export const discardPcpProposalAction = callAction(pcp.discardPcpProposal)
export const disconnectPcpAction = callAction(pcp.disconnect)
export const listToolCallsAction = callAction(pcp.listToolCalls)
export const declineToolCallAction = callAction(pcp.declineToolCall)
export const getFixerToolsAction = callAction(pcp.getFixerTools)
export const proposeFixerToolsAction = callAction(pcp.proposeFixerTools)
export const restrictFixerToolsAction = callAction(pcp.restrictFixerTools)

/**
 * What lets a fixer do more is for a signed-in admin's browser alone. These
 * are left out of the action registry on purpose, so MCP has no such tool: an
 * agent, which reads reports too, can never say yes.
 */
type By = { orgId: string; by: { userId: string; name: string } }

const byPerson = async <T extends object>(
  run: (from: By) => Promise<Result<T>>,
): Promise<ActionState<T>> =>
  guarded<T>(async () => {
    const from = await fromBrowser()
    if (!from.ok) return from
    const { admin, org } = from
    const result = await run({
      orgId: org.id,
      by: { userId: admin.id, name: admin.name },
    })
    revalidatePath("/", "layout")
    return result
  })

/** Answers with where to sign in: the PCP's own page. */
export async function connectPcpAction(input: { address: string }) {
  return byPerson<{ url: string }>(({ orgId, by }) =>
    startPcp(
      getDb(),
      { orgId, address: String(input.address), userId: by.userId },
      new Date(),
    ),
  )
}

/** Yes to the PCP that was asked for: the address its page showed. */
export async function approvePcpAction(input: { proposal: string }) {
  return byPerson<{ url: string }>(async ({ orgId, by }) => {
    const asked = await pcpProposal(getDb(), orgId)
    if (asked?.proposal !== String(input.proposal)) {
      return fail("NOT_FOUND", pcpErrors.requestOver)
    }
    const { address } = asked
    return startPcp(getDb(), { orgId, address, userId: by.userId }, new Date())
  })
}

/** Yes to all that was asked for on that page. */
export async function approveFixerToolsAction(input: { proposal: string }) {
  return byPerson<object>(({ orgId }) =>
    approveTools(getDb(), { orgId, proposal: String(input.proposal) }),
  )
}

export async function approveToolCallAction(input: {
  callId: string
  always: boolean
}) {
  return byPerson<{ callId: string }>(async (from) => {
    const result = await approveCall(
      getDb(),
      {
        ...from,
        callId: String(input.callId),
        always: input.always === true,
      },
      new Date(),
    )
    if (result.ok) kickJobs(getDb())
    return result
  })
}

export async function turnFixerToolsOnAction(input: { app: string }) {
  return byPerson<object>(({ orgId }) =>
    turnToolsOn(getDb(), { orgId, slug: String(input.app) }),
  )
}

export async function allowFixerToolAction(input: {
  app: string
  tool: string
}) {
  return byPerson<object>(({ orgId }) =>
    allowTool(getDb(), {
      orgId,
      slug: String(input.app),
      tool: String(input.tool).trim(),
    }),
  )
}
