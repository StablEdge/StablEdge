/**
 * 对话能不能「继续」（docs/手机随行配对方案.md §6.16），纯函数。
 *
 * - `harness`：Agent Complex 计划被打断（与桌面输入框上方的恢复卡同一判定 `findInterruptedHarnessPlan`）。
 * - `model_failure`：压缩后模型调用失败、留下了恢复卡（`recoverable_model_failure` 段），且后面没有新轮次。
 * - `agent`：普通对话上一轮没正常结束——桌面这次运行中报过可重试的错误，或最后一轮有工具已开始、
 *   结果没回来（应用中途退出 / 断网）。续跑方式是发一条普通消息「继续」，宿主会把上一轮的中断记录
 *   随请求下发给模型（commands/agent/interrupt.rs），模型据此从断点接着做。
 */
import type { ChatSegment } from "../../entities/chat/types";
import type { StoredPlan } from "../../entities/chat/planTypes";
import { findInterruptedHarnessPlan } from "../../stores/planHelpers";

export type MobileResumable =
  | { kind: "harness"; plan_id: string; revision: number; todo?: string }
  /** `model_key` 是失败时用的模型（桌面恢复卡默认换用它）；记录里没有时为 null，续跑用对话当前模型。 */
  | { kind: "model_failure"; model_key: string | null }
  | { kind: "agent" };

const TODO_LIMIT = 120;

/** 续跑卡上显示的当前步骤。 */
function currentTodo(plan: StoredPlan): string | undefined {
  const runtime = plan.harnessResume;
  const todos = runtime?.currentExecutionTodos?.length ? runtime.currentExecutionTodos : plan.todos;
  const byId = runtime?.currentTodoId
    ? todos.find((todo) => todo.id === runtime.currentTodoId)
    : undefined;
  const todo = byId ?? todos[runtime?.currentTodoIndex ?? -1];
  const text = todo?.content?.trim();
  return text ? [...text].slice(0, TODO_LIMIT).join("") : undefined;
}

export function harnessPlanOf(segments: readonly ChatSegment[] | undefined): StoredPlan | null {
  const plan = segments ? findInterruptedHarnessPlan([...segments]) : null;
  const runtime = plan?.harnessResume;
  return runtime?.resumable && runtime.lifecycle === "active" ? plan : null;
}

/** 最后一轮里的模型失败恢复卡（之后没有别的轮次），以及续跑要求的摘要段。 */
export function modelFailureOf(segments: readonly ChatSegment[] | undefined): ChatSegment | null {
  if (!segments?.some((segment) => segment.segType === "summary" && segment.content.trim())) {
    return null;
  }
  let failure: ChatSegment | null = null;
  for (const segment of segments) {
    if (segment.segType === "recoverable_model_failure") failure = segment;
    else if (failure && segment.turnId !== failure.turnId && segment.seqNo > failure.seqNo) {
      failure = null;
    }
  }
  return failure;
}

/** 最后一轮是 Agent 回合，且有工具调用没等到结果。 */
function danglingTool(segments: readonly ChatSegment[] | undefined): boolean {
  const last = segments?.[segments.length - 1];
  if (!segments || !last || last.role === "user") return false;
  const turn = segments.filter((segment) => segment.turnId === last.turnId);
  const done = new Set(
    turn.filter((s) => s.segType === "tool_result").map((s) => s.toolCallId ?? ""),
  );
  return turn.some(
    (segment) =>
      segment.segType === "tool_call" &&
      Boolean(segment.toolCallId) &&
      !done.has(segment.toolCallId ?? "") &&
      !segment.metadata?.hidden,
  );
}

export function failureModelKey(failure: ChatSegment): string | null {
  const key = failure.metadata?.modelKey;
  return typeof key === "string" && key && key !== "auto" ? key : null;
}

export function resumableOf(input: {
  segments: readonly ChatSegment[] | undefined;
  streaming: boolean;
  /** 桌面这次运行中这条对话报过错，且错误可以重试。 */
  retryableError: boolean;
}): MobileResumable | null {
  const { segments, streaming, retryableError } = input;
  if (streaming) return null;
  const plan = harnessPlanOf(segments);
  if (plan?.harnessResume) {
    const todo = currentTodo(plan);
    return {
      kind: "harness",
      plan_id: plan.harnessResume.planId,
      revision: plan.harnessResume.revision,
      ...(todo ? { todo } : {}),
    };
  }
  const failure = modelFailureOf(segments);
  if (failure) return { kind: "model_failure", model_key: failureModelKey(failure) };
  return retryableError || danglingTool(segments) ? { kind: "agent" } : null;
}
