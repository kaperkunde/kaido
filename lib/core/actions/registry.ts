import type { AnyAction } from "@/lib/core/contracts/action"
import { usesPcp } from "@/lib/core/pcp/connection"
import type { Db } from "@/lib/db"

import { actions as access } from "./access"
import { actions as apps } from "./apps"
import { actions as branches } from "./branches"
import { actions as branding } from "./branding"
import { actions as chat } from "./chat"
import { actions as fix } from "./fix"
import { actions as forge } from "./forge"
import { actions as intake } from "./intake"
import { actions as main } from "./main"
import { actions as model } from "./model"
import { actions as notifications } from "./notifications"
import { actions as orgs } from "./orgs"
import { actions as outages } from "./outages"
import { actions as pcp, connecting } from "./pcp"
import { actions as pulls } from "./pulls"
import { actions as reads } from "./reads"
import { actions as review } from "./review"
import { actions as rules } from "./rules"
import { actions as trust } from "./trust"

/** Every admin action. The UI binds each; MCP serves `servedActions`. */
export const registry: readonly AnyAction[] = [
  ...orgs,
  ...apps,
  ...intake,
  ...review,
  ...rules,
  ...chat,
  ...forge,
  ...fix,
  ...branding,
  ...trust,
  ...pulls,
  ...main,
  ...branches,
  ...reads,
  ...outages,
  ...model,
  ...pcp,
  ...access,
  ...notifications,
]

/**
 * What MCP serves: those about a PCP only while an organization has one, but
 * for what connects one.
 */
export async function servedActions(db: Db): Promise<readonly AnyAction[]> {
  return (await usesPcp(db))
    ? registry
    : registry.filter(
        (action) => !pcp.includes(action) || connecting.includes(action),
      )
}
