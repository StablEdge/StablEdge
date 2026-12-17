import type { ChatSegment, StoredPlan } from "../entities/chat/types";
import { PLAN_CONTEXT_INTENT, PLAN_STATUS } from "../entities/chat/planConstants";

export function generateTitle(content: string): string {
  const trimmed = content.trim().replace(/\n/g, " ");
  return trimmed.length > 30 ? `${trimmed.slice(0, 30)}...` : trimmed;
}

export function parseToolInput(raw: string): Record<string, unknown> {
  const text = raw.trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : { input: parsed };
  } catch {
    try {
      const normalized = text
        .replace(/([{,]\s*)'([^']+?)'\s*:/g, '$1"$2":')
        .replace(/:\s*'([^']*?)'/g, ': "$1"');
      const parsed = JSON.parse(normalized);
      return parsed && typeof parsed === "object" ? parsed : { input: parsed };
    } catch {
      return { input: text };
    }
  }
}

export function isStoredPlan(value: unknown): value is StoredPlan {
  if (!value || typeof value !== "object") return false;
  const plan = value as StoredPlan;
  return typeof plan.plan_id === "string" && typeof plan.title === "string";
}

export function planToHistoryText(plan: StoredPlan): string {
  const lines = [`# ${plan.title}`, "", plan.summary || ""];
  if (Array.isArray(plan.todos) && plan.todos.length) {
    lines.push("", "## Todo");
    for (const todo of plan.todos) {
      if (!todo || typeof todo !== "object") continue;
      lines.push(`- [${todo.status}] ${todo.content}`);
    }
  }
  if (Array.isArray(plan.assumptions) && plan.assumptions.length) {
    lines.push("", "## 假设");
    lines.push(...plan.assumptions.map((item) => `- ${item}`));
  }
  if (Array.isArray(plan.open_questions) && plan.open_questions.length) {
    lines.push("", "## 待确认");
    lines.push(...plan.open_questions.map((item) => `- ${item}`));
  }
  return lines.join("\n").trim();
}

export function getSegmentPlan(segment: ChatSegment): StoredPlan | undefined {
  const candidate = segment.metadata?.plan;
  return isStoredPlan(candidate) ? candidate : undefined;
}

/**
 * 渲染用的方案状态。旧版前端执行 Plan 方案时写的是 `executing`，而执行进度从不回写方案 todo，
 * 卡片会永远停在「执行中」；没有 `harnessResume` 的 `executing` 一律按 `handed_off` 显示，不改库。
 */
export function effectivePlanStatus(plan: StoredPlan): string {
  const status = plan.status || PLAN_STATUS.AWAITING_CONFIRMATION;
  if (status === PLAN_STATUS.EXECUTING && !plan.harnessResume) return PLAN_STATUS.HANDED_OFF;
  return status;
}

/**
 * 方案是否仍在执行（卡片显示「执行中」、输入框上方停靠进度条）。只有 harness 方案的 todo
 * 由执行器逐项回写；Plan 模式方案交给 Agent 后的进度由 agent 自己的 todo 清单承载。
 */
export function isPlanExecuting(plan: StoredPlan): boolean {
  // 旧数据里 todos 可能不是数组（前端空值审查 B1）。
  const todos = Array.isArray(plan.todos) ? plan.todos : [];
  const allDone =
    todos.length > 0 &&
    todos.every((todo) => todo.status === "completed" || todo.status === "completed_unverified");
  return effectivePlanStatus(plan) === PLAN_STATUS.EXECUTING && !allDone;
}

/**
 * 卡内修改发给 sidecar 的 `plan_context`：旧方案（并入卡上已填的答案）加显式修改意图。
 * Host 原样透传 `plan_context`，sidecar 只在 `intent=revise` 时按修改处理。
 */
export function buildRevisePlanContext(
  plan: StoredPlan,
  answeredQuestions?: Record<string, string>,
): StoredPlan {
  return {
    ...plan,
    answered_questions: { ...(plan.answered_questions || {}), ...(answeredQuestions || {}) },
    intent: PLAN_CONTEXT_INTENT.REVISE,
    revise_of: plan.plan_id,
  };
}

/** 方案卡还能否点「执行」：已执行、已交付、已替代、已结束的方案都不能再执行。 */
export function isPlanExecutable(plan: StoredPlan): boolean {
  return effectivePlanStatus(plan) === PLAN_STATUS.AWAITING_CONFIRMATION;
}

export function findInterruptedHarnessPlan(segments: ChatSegment[]): StoredPlan | null {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const plan = getSegmentPlan(segments[index]);
    if (plan?.harnessResume?.resumable && plan.harnessResume.interrupted) return plan;
  }
  return null;
}
