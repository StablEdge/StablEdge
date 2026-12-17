/**
 * `issue_progress`（任务详情「执行进度」）的过渡封装。
 *
 * 宿主源头已加命令与 `IssueProgress`（`src-tauri/src/issues/progress.rs`），但
 * `src/generated/commands.ts` 要等维护者跑 `codegen:commands` 才有类型。在那之前结果按 `unknown`
 * 收下，用类型守卫缩窄；codegen 之后改成 `issueCommands.ts` 里的 `R<"issueProgress">`
 * 并删掉这里的手写接口。
 */
import { CMD } from "./commands";
import { invokeCommand } from "./invoke";

/** 与 Rust `IssueStepStatus` 逐字一致。 */
export const ISSUE_STEP_STATUSES = ["pending", "in_progress", "completed"] as const;
export type IssueStepStatusView = (typeof ISSUE_STEP_STATUSES)[number];

/** 与 Rust `IssueProgressStep` / `IssueProgress`（camelCase）逐字一致。 */
export interface IssueProgressStepView {
  title: string;
  status: IssueStepStatusView;
}

export interface IssueProgressView {
  done: number;
  total: number;
  steps: IssueProgressStepView[];
  lastActivityAt: number;
}

function isStep(value: unknown): value is IssueProgressStepView {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.title === "string" &&
    ISSUE_STEP_STATUSES.some((status) => status === record.status)
  );
}

export function isIssueProgress(value: unknown): value is IssueProgressView {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.done === "number" &&
    typeof record.total === "number" &&
    typeof record.lastActivityAt === "number" &&
    Array.isArray(record.steps) &&
    record.steps.every(isStep)
  );
}

/** 负责对话最新的计划清单；形状不对时为 `null`（任务不存在时宿主报 `ISSUE_NOT_FOUND`）。 */
export async function getIssueProgress(issueId: string): Promise<IssueProgressView | null> {
  const raw = await invokeCommand<unknown>(CMD.ISSUE_PROGRESS, { issueId });
  return isIssueProgress(raw) ? raw : null;
}
