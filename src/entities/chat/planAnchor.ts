import type { ChatSegment } from "./types";

/**
 * 方案卡在对话区里的定位锚点。
 *
 * 渲染投影里的方案部件只带 `plan_id`，不带段 id（`renderTurns` 已超行数上限，不再往里加字段），
 * 所以方案卡用 `plan:<plan_id>` 作锚点：系统通知点击、对话内定位都按这个值找卡片，
 * 需要落到具体段时再按 `plan_id` 反查。
 */
export const PLAN_ANCHOR_PREFIX = "plan:";

export function planAnchorId(planId: string): string {
  return `${PLAN_ANCHOR_PREFIX}${planId}`;
}

/** 锚点是方案卡时返回其 `plan_id`，否则返回 null（普通段 id）。 */
export function planIdFromAnchor(anchorId: string): string | null {
  if (!anchorId.startsWith(PLAN_ANCHOR_PREFIX)) return null;
  const planId = anchorId.slice(PLAN_ANCHOR_PREFIX.length);
  return planId || null;
}

function segmentPlanId(segment: ChatSegment): string | null {
  if (segment.segType !== "plan") return null;
  const plan = segment.metadata?.plan as { plan_id?: unknown } | undefined;
  return typeof plan?.plan_id === "string" ? plan.plan_id : null;
}

/** 渲染部件是否就是该锚点所指的方案卡（结构类型，避免反向依赖渲染投影模块）。 */
export function partIsPlanAnchor(
  part: { type: string; plan?: { plan_id?: string } },
  anchorId: string,
): boolean {
  const planId = planIdFromAnchor(anchorId);
  return planId !== null && part.type === "plan" && part.plan?.plan_id === planId;
}

/** 段是否对应该锚点：段 id 相同，或锚点是方案卡且段是同一方案。 */
export function segmentMatchesAnchor(segment: ChatSegment, anchorId: string): boolean {
  if (segment.id === anchorId) return true;
  const planId = planIdFromAnchor(anchorId);
  return planId !== null && segmentPlanId(segment) === planId;
}
