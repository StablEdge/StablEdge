/**
 * 外部来源接入后交给 Agent（Q175-D5）的纯逻辑：负责人默认值、档位封顶、档位取值。
 * 能不能交给 Agent 由宿主算好（`IntakeItem.handoffAllowed`），这里不重复判定来源。
 */
import type { IntakeItem, Tier } from "../../../generated/commands";
import type { AssigneeValue } from "../assigneeValue";
import { EXTERNAL_HANDOFF_CAP, HANDOFF_DEFAULT_PICK, TIER_ORDER } from "./constants";

/** 外部来源可交给 Agent 时负责人的初始值：本人（不交给 Agent）。 */
export function handoffPicker(): AssigneeValue {
  return { ...HANDOFF_DEFAULT_PICK };
}

/** 选的负责人是不是 Agent（新开对话或已有对话）。 */
export function pickedAgent(picked: AssigneeValue | null): boolean {
  return picked !== null && picked.assignee !== HANDOFF_DEFAULT_PICK.assignee;
}

/** 外部来源选了 Agent：档位封顶「只做到本地」。Agent 来源、或交给自己时不变。 */
export function intakeTierCap(
  item: Pick<IntakeItem, "capTier" | "agent">,
  picked: AssigneeValue | null,
): Tier {
  if (item.agent || !pickedAgent(picked)) return item.capTier;
  return lowerTier(item.capTier, EXTERNAL_HANDOFF_CAP);
}

/** 两档里低的那个。 */
export function lowerTier(a: Tier, b: Tier): Tier {
  return TIER_ORDER.indexOf(a) <= TIER_ORDER.indexOf(b) ? a : b;
}

/** 选过的档位超出了可选范围（换成交给 Agent 后）就取范围里最高的一档。 */
export function clampTier(tier: Tier, offered: readonly Tier[]): Tier {
  if (offered.includes(tier)) return tier;
  return offered[offered.length - 1] ?? tier;
}

/** 是否要显示「只做到本地」的封顶说明。 */
export function showsHandoffCap(
  item: Pick<IntakeItem, "agent">,
  picked: AssigneeValue | null,
): boolean {
  return !item.agent && pickedAgent(picked);
}
