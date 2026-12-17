/**
 * 执行轮收尾时给方案卡定状态（Plan 模式优化方案 §4.2）。
 *
 * 「执行方案」把卡片置为 `executing` 只是本轮在途的瞬时态：Lite 执行从不回写方案 todo，
 * 卡片若一直停在 `executing`，输入框上方就会挂着一条 0/N 的方案进度条。本轮正常结束写
 * `handed_off`（进度交给 agent 的 todo 清单）；中止 / 出错回退 `awaiting_confirmation`，
 * 卡片可以再执行一次。harness 方案带 `harnessResume`，由 checkpoint 推进，这里不碰。
 */
import type { ChatSegment, StoredPlan } from "../../entities/chat/types";
import {
  PLAN_CONTEXT_INTENT,
  PLAN_EXECUTION_META_KEY,
  PLAN_STATUS,
} from "../../entities/chat/planConstants";
import { getSegmentPlan, isStoredPlan, planToHistoryText } from "../planHelpers";

/** 本轮被交给执行的方案 id：执行轮用户段带的 planContext，加上 plan_execute_started 落的副本。 */
function executedPlanIds(segments: ChatSegment[], assistantTurnId: string): Set<string> {
  const ids = new Set<string>();
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i];
    if (segment.role !== "user") continue;
    const planContext = segment.metadata?.planContext;
    // 卡内修改带的旧方案不是本轮执行的方案。
    if (isStoredPlan(planContext) && planContext.intent !== PLAN_CONTEXT_INTENT.REVISE) {
      ids.add(planContext.plan_id);
    }
    break;
  }
  for (const segment of segments) {
    const marked = segment.metadata?.[PLAN_EXECUTION_META_KEY];
    if (segment.turnId === assistantTurnId && typeof marked === "string") ids.add(marked);
  }
  return ids;
}

function withPlan(segment: ChatSegment, plan: StoredPlan): ChatSegment {
  return {
    ...segment,
    content: planToHistoryText(plan),
    metadata: { ...(segment.metadata || {}), plan },
  };
}

/**
 * 返回收尾后的 segments：`succeeded` 为真写 `handed_off`，否则回退待确认。只改仍处于
 * `executing` 且不是 harness 的方案，已被替代或用户手动改过的状态原样保留。
 */
export function settlePlanExecution(
  segments: ChatSegment[],
  assistantTurnId: string,
  succeeded: boolean,
): ChatSegment[] {
  const ids = executedPlanIds(segments, assistantTurnId);
  if (ids.size === 0) return segments;
  const nextStatus = succeeded ? PLAN_STATUS.HANDED_OFF : PLAN_STATUS.AWAITING_CONFIRMATION;
  return segments.map((segment) => {
    if (segment.segType !== "plan") return segment;
    const plan = getSegmentPlan(segment);
    if (!plan || !ids.has(plan.plan_id) || plan.harnessResume) return segment;
    if (plan.status !== PLAN_STATUS.EXECUTING) return segment;
    return withPlan(segment, { ...plan, status: nextStatus });
  });
}
