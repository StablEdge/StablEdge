/**
 * P7-2 抽出：plan_start / plan_done / plan_execute_started / await_user_confirm /
 * todo_delta 五个事件的处理函数与共享的 plan upsert / todo delta 合并逻辑。
 */
import type { ChatState } from "../chatState";
import type { PlanTodo, StoredPlan } from "../../entities/chat/types";
import { getSegmentPlan, planToHistoryText } from "../planHelpers";
import { appendAssistantSegment, type StreamContext } from "./streamSegments";
import { setThreadStatus, statusI18nRef } from "./streamStatus";
import { notifyPlanConfirmation } from "./streamNotifications";
import { PLAN_EXECUTION_META_KEY, PLAN_STATUS } from "../../entities/chat/planConstants";
import {
  normalizePlanTodo,
  normalizeStoredPlan,
  planTodosOf,
} from "../../entities/chat/planNormalize";
import { logger } from "../../platform/log";

/** 入口校验（前端空值审查 B1）：结构不对的方案 / 待办不落库，只记一条日志。 */
function logDropped(eventName: string) {
  logger.warn(`[stream] ${eventName} dropped: malformed payload`);
}

export function upsertPlanSegment(
  ctx: StreamContext,
  plan: StoredPlan,
  extraMetadata: Record<string, unknown> = {},
) {
  appendAssistantSegment(ctx, "plan", planToHistoryText(plan), {
    metadata: { plan, ...extraMetadata },
  });
}

export function applyTodoDelta(ctx: StreamContext, incoming: PlanTodo, planId?: string) {
  const { threadId: tid } = ctx;
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[tid] || [];
    let changed = false;
    const next = current.map((segment) => {
      if (segment.segType !== "plan") return segment;
      const plan = getSegmentPlan(segment);
      if (!plan) return segment;
      if (planId && plan.plan_id && plan.plan_id !== planId) return segment;
      const todos = planTodosOf(plan).map((todo) =>
        todo.id === incoming.id ? { ...todo, ...incoming } : todo,
      );
      const hasTodo = todos.some((todo) => todo.id === incoming.id);
      const nextPlan: StoredPlan = {
        ...plan,
        todos: hasTodo ? todos : [...todos, incoming],
      };
      changed = true;
      return {
        ...segment,
        content: planToHistoryText(nextPlan),
        metadata: { ...(segment.metadata || {}), plan: nextPlan },
      };
    });
    if (!changed) return {};
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: next,
      },
    };
  });
}

/** 状态行只存 i18n 引用，由 `localizedStatus` 按当前界面语言翻译。 */
export const PLAN_STATUS_LINE = {
  GENERATING: statusI18nRef("plan.statusLine.generating"),
  AWAITING_CONFIRM: statusI18nRef("plan.statusLine.awaitingConfirm"),
  EXECUTING: statusI18nRef("plan.statusLine.executing"),
} as const;

export function handlePlanStart(ctx: StreamContext) {
  setThreadStatus(ctx, PLAN_STATUS_LINE.GENERATING);
}

/** 卡内修改产出新方案后，把被替代的旧卡置为 `superseded`（不可再执行）。 */
function markPlanSuperseded(ctx: StreamContext, planId: string) {
  const { threadId: tid } = ctx;
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[tid] || [];
    let changed = false;
    const next = current.map((segment) => {
      const plan = segment.segType === "plan" ? getSegmentPlan(segment) : null;
      if (!plan || plan.plan_id !== planId || plan.status === PLAN_STATUS.SUPERSEDED) {
        return segment;
      }
      changed = true;
      const nextPlan: StoredPlan = { ...plan, status: PLAN_STATUS.SUPERSEDED };
      return {
        ...segment,
        content: planToHistoryText(nextPlan),
        metadata: { ...(segment.metadata || {}), plan: nextPlan },
      };
    });
    return changed ? { segmentsByThread: { ...s.segmentsByThread, [tid]: next } } : {};
  });
}

export function handlePlanDone(evt: Record<string, unknown>, ctx: StreamContext) {
  if (!evt.plan) return;
  const plan = normalizeStoredPlan(evt.plan);
  if (!plan) {
    logDropped("plan_done");
    return;
  }
  const supersedes = typeof evt.supersedes === "string" ? evt.supersedes : undefined;
  if (supersedes && supersedes !== plan.plan_id) markPlanSuperseded(ctx, supersedes);
  upsertPlanSegment(ctx, plan);
}

export function handleTodoDelta(evt: Record<string, unknown>, ctx: StreamContext) {
  if (!evt.todo) return;
  const todo = normalizePlanTodo(evt.todo, true);
  if (!todo) {
    logDropped("todo_delta");
    return;
  }
  applyTodoDelta(ctx, todo, typeof evt.plan_id === "string" ? evt.plan_id : undefined);
}

/** 本轮最新的方案 id：方案确认提醒点击后据此滚到方案卡。 */
function latestTurnPlanId(ctx: StreamContext): string | undefined {
  const segments = ctx.get().segmentsByThread[ctx.threadId] || [];
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment.segType !== "plan" || segment.turnId !== ctx.assistantTurnId) continue;
    const planId = getSegmentPlan(segment)?.plan_id;
    if (planId) return planId;
  }
  return undefined;
}

export function handleAwaitUserConfirm(ctx: StreamContext) {
  setThreadStatus(ctx, PLAN_STATUS_LINE.AWAITING_CONFIRM);
  notifyPlanConfirmation(ctx.threadId, ctx.assistantTurnId, latestTurnPlanId(ctx));
}

export function handlePlanExecuteStarted(evt: Record<string, unknown>, ctx: StreamContext) {
  const plan = evt.plan ? normalizeStoredPlan(evt.plan) : null;
  if (evt.plan && !plan) logDropped("plan_execute_started");
  if (plan) {
    upsertPlanSegment(
      ctx,
      { ...plan, status: PLAN_STATUS.EXECUTING },
      { [PLAN_EXECUTION_META_KEY]: plan.plan_id },
    );
  }
  setThreadStatus(ctx, PLAN_STATUS_LINE.EXECUTING);
}
