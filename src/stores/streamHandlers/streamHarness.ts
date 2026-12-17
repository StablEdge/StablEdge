/**
 * Harness（Agent Complex 档）三事件的处理：
 *
 * - `harness_plan`：start 节点产出 → 复用计划模式的 plan segment / UI 渲染
 *   todo 进度（status 直接置 executing：harness 无"等待确认"阶段）；
 * - `todo_status`：review 验收推进 → 按 todo_id/index 只更新对应 todo 的
 *   状态与 Reviewer 原因（旧 `forced_pass` 迁移为 completed_unverified）；
 * - `harness_summary`：end 节点最终总结 → 独立 `harness_summary` segment
 *   （收尾卡片），并由 historyBuilder 以紧凑条目回流后续轮次上下文。
 */
import type { ChatState } from "../chatState";
import {
  HARNESS_STOP_KIND,
  type ChatSegment,
  type HarnessResumeProjection,
  type HarnessStopKind,
  type PlanTodo,
  type StoredPlan,
} from "../../entities/chat/types";
import {
  normalizeStoredPlan,
  normalizeTodoItems,
  planTodosOf,
} from "../../entities/chat/planNormalize";
import { logger } from "../../platform/log";
import { getSegmentPlan, planToHistoryText } from "../planHelpers";
import { upsertPlanSegment } from "./streamPlan";
import { mergeStopKind } from "./harnessStop";
import type { StreamContext } from "./streamSegments";
import { getNextSeqNo, sortSegments } from "../renderTurns";

/** sidecar `todo_status.status` 取值（真源 `python/app/agent/constants.py`）。 */
export const TODO_STATUS_VALUE = {
  IN_PROGRESS: "in_progress",
  AWAITING_REVIEW: "awaiting_review",
  REVISION_REQUIRED: "revision_required",
  COMPLETED: "completed",
  COMPLETED_UNVERIFIED: "completed_unverified",
  FORCED_PASS: "forced_pass",
} as const;

/** 传了 `stopKind` 表示流已停下、该显示续跑卡；不传是在途流里的 checkpoint。 */
export function projectionFromEvent(
  evt: Record<string, unknown>,
  stopKind?: HarnessStopKind,
): HarnessResumeProjection | null {
  if (typeof evt.plan_id !== "string" || typeof evt.revision !== "number") return null;
  const lifecycle =
    evt.lifecycle === "completed" || evt.lifecycle === "abandoned" ? evt.lifecycle : "active";
  return {
    schemaVersion: typeof evt.schema_version === "number" ? evt.schema_version : 1,
    planId: evt.plan_id,
    revision: evt.revision,
    lifecycle,
    resumable: evt.resumable === true && lifecycle === "active",
    interrupted: stopKind !== undefined,
    ...(stopKind ? { stopKind } : {}),
    currentTodoIndex: typeof evt.current_todo_index === "number" ? evt.current_todo_index : 0,
    currentTodoId: typeof evt.current_todo_id === "string" ? evt.current_todo_id : undefined,
    currentTodoStatus:
      typeof evt.current_todo_status === "string" ? evt.current_todo_status : undefined,
    currentExecutionTodos: Array.isArray(evt.current_execution_todos)
      ? normalizeTodoItems(evt.current_execution_todos)
      : undefined,
    updatedAt: typeof evt.updated_at === "number" ? evt.updated_at : undefined,
  };
}

/** 加载对话时取回的活动计划：默认「暂停」，落盘的中断信号见 `mergeStopKind`。 */
export function projectionFromSnapshot(snapshot: object): HarnessResumeProjection | null {
  return projectionFromEvent(snapshot as Record<string, unknown>, HARNESS_STOP_KIND.PAUSED);
}

export function patchHarnessProjection(
  segments: ChatSegment[],
  projection: HarnessResumeProjection,
): ChatSegment[] {
  return segments.map((segment) => {
    if (segment.segType !== "plan") return segment;
    const plan = getSegmentPlan(segment);
    if (!plan || plan.plan_id !== projection.planId) return segment;
    const nextPlan: StoredPlan = {
      ...plan,
      harnessResume: mergeStopKind(plan.harnessResume, projection),
      ...(projection.currentTodoId && projection.currentExecutionTodos
        ? {
            executionTodos: {
              ...(plan.executionTodos || {}),
              [projection.currentTodoId]: projection.currentExecutionTodos,
            },
          }
        : {}),
      ...(projection.lifecycle === "abandoned" ? { status: "abandoned" } : {}),
      ...(projection.lifecycle === "completed" ? { status: "completed" } : {}),
    };
    return {
      ...segment,
      content: planToHistoryText(nextPlan),
      metadata: { ...(segment.metadata || {}), plan: nextPlan },
    };
  });
}

export function handleHarnessPlan(evt: Record<string, unknown>, ctx: StreamContext) {
  if (!evt.plan) return;
  // 入口校验（B1）：结构不对的方案不落库，只记日志。
  const plan = normalizeStoredPlan(evt.plan);
  if (!plan) {
    logger.warn("[stream] harness_plan dropped: malformed plan payload");
    return;
  }
  // sidecar 在派发本帧后才把首个 todo 置 in_progress（state 内），帧里仍是
  // pending；前端落卡时同步标记，与后端执行态一致。
  const todos = plan.todos.map((todo, i) =>
    i === 0 ? { ...todo, status: "in_progress" as const } : todo,
  );
  const revision = typeof evt.revision === "number" ? evt.revision : 0;
  upsertPlanSegment(ctx, {
    ...plan,
    todos,
    status: "executing",
    ...(revision > 0
      ? {
          harnessResume: {
            schemaVersion: typeof evt.schema_version === "number" ? evt.schema_version : 1,
            planId: plan.plan_id,
            revision,
            lifecycle: "active",
            resumable: true,
            interrupted: false,
            currentTodoIndex: 0,
          } satisfies HarnessResumeProjection,
        }
      : {}),
  });
}

export function handleHarnessCheckpoint(evt: Record<string, unknown>, ctx: StreamContext) {
  const projection = projectionFromEvent(evt);
  if (!projection) return;
  const tid = ctx.threadId;
  ctx.set((s: ChatState) => ({
    segmentsByThread: {
      ...s.segmentsByThread,
      [tid]: patchHarnessProjection(s.segmentsByThread[tid] || [], projection),
    },
  }));
}

export function handleExecutorTodoUpdate(evt: Record<string, unknown>, ctx: StreamContext) {
  if (
    typeof evt.plan_id !== "string" ||
    typeof evt.parent_todo_id !== "string" ||
    !Array.isArray(evt.todos)
  ) {
    return;
  }
  const planId = evt.plan_id;
  const parentTodoId = evt.parent_todo_id;
  const todos = normalizeTodoItems(evt.todos);
  const tid = ctx.threadId;
  ctx.set((s: ChatState) => ({
    segmentsByThread: {
      ...s.segmentsByThread,
      [tid]: (s.segmentsByThread[tid] || []).map((segment) => {
        if (segment.segType !== "plan") return segment;
        const plan = getSegmentPlan(segment);
        if (!plan || plan.plan_id !== planId) return segment;
        const nextPlan: StoredPlan = {
          ...plan,
          executionTodos: { ...(plan.executionTodos || {}), [parentTodoId]: todos },
        };
        return {
          ...segment,
          content: planToHistoryText(nextPlan),
          metadata: { ...(segment.metadata || {}), plan: nextPlan },
        };
      }),
    },
  }));
}

function resolveTodoPatch(status: string): Partial<PlanTodo> | null {
  if (status === TODO_STATUS_VALUE.IN_PROGRESS) return { status: "in_progress" };
  if (status === TODO_STATUS_VALUE.AWAITING_REVIEW) return { status: "awaiting_review" };
  if (status === TODO_STATUS_VALUE.REVISION_REQUIRED) return { status: "revision_required" };
  if (status === TODO_STATUS_VALUE.COMPLETED) return { status: "completed" };
  if (
    status === TODO_STATUS_VALUE.COMPLETED_UNVERIFIED ||
    status === TODO_STATUS_VALUE.FORCED_PASS
  ) {
    return { status: "completed_unverified", forcedPass: status === TODO_STATUS_VALUE.FORCED_PASS };
  }
  return null;
}

export function applyTodoStatus(
  ctx: StreamContext,
  todoId: string,
  index: number,
  status: string,
  review: { reason?: string; feedback?: string; degradedReason?: string } = {},
) {
  const statusPatch = resolveTodoPatch(status);
  const patch: Partial<PlanTodo> | null = statusPatch
    ? {
        ...statusPatch,
        ...(review.reason ? { reviewReason: review.reason } : {}),
        ...(review.feedback ? { reviewFeedback: review.feedback } : {}),
        ...(review.degradedReason ? { degradedReason: review.degradedReason } : {}),
      }
    : null;
  if (!patch) return;
  const { threadId: tid } = ctx;
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[tid] || [];
    let changed = false;
    const next = current.map((segment) => {
      if (segment.segType !== "plan") return segment;
      const plan = getSegmentPlan(segment);
      if (!plan) return segment;
      const todos = planTodosOf(plan).map((todo, i) => {
        const matched = todoId ? todo.id === todoId : i === index;
        return matched ? { ...todo, ...patch } : todo;
      });
      changed = true;
      const nextPlan: StoredPlan = { ...plan, todos };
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

export function handleTodoStatus(evt: Record<string, unknown>, ctx: StreamContext) {
  applyTodoStatus(
    ctx,
    typeof evt.todo_id === "string" ? evt.todo_id : "",
    typeof evt.index === "number" ? evt.index : -1,
    typeof evt.status === "string" ? evt.status : "",
    {
      reason: typeof evt.reason === "string" ? evt.reason : undefined,
      feedback: typeof evt.feedback === "string" ? evt.feedback : undefined,
      degradedReason: typeof evt.degraded_reason === "string" ? evt.degraded_reason : undefined,
    },
  );
}

export function handleHarnessSummary(evt: Record<string, unknown>, ctx: StreamContext) {
  if (typeof evt.summary !== "string" || !evt.summary.trim()) return;
  const planId = typeof evt.plan_id === "string" ? evt.plan_id : "plan";
  const eventId =
    typeof evt.event_id === "string"
      ? evt.event_id
      : `harness-summary:${ctx.assistantTurnId}:${planId}`;
  const segmentId = `seg-${eventId}`;
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[ctx.threadId] || [];
    const existing = current.find((segment) => segment.id === segmentId);
    const next: ChatSegment = existing
      ? { ...existing, content: evt.summary as string, eventId }
      : {
          id: segmentId,
          threadId: ctx.threadId,
          turnId: ctx.assistantTurnId,
          seqNo: getNextSeqNo(current),
          createdAt: Date.now(),
          role: "assistant",
          segType: "harness_summary",
          content: evt.summary as string,
          eventId,
          metadata: { planId },
        };
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [ctx.threadId]: sortSegments(
          existing
            ? current.map((segment) => (segment.id === segmentId ? next : segment))
            : [...current, next],
        ),
      },
    };
  });
}
