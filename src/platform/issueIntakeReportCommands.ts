/**
 * `issue_intake_last_report`（设置 › 接入「最近研判」）的过渡封装。
 *
 * 宿主源头已加命令与 `IntakeTickSummary`（`src-tauri/src/issues/intake/tick_report.rs`），但
 * `src/generated/commands.ts` 要等维护者跑 `codegen:commands` 才有类型。在那之前结果按 `unknown`
 * 收下，用类型守卫缩窄；codegen 之后改成 `issueIntakeCommands.ts` 里的 `R<"issueIntakeLastReport">`
 * 并删掉这里的手写接口。
 */
import { CMD } from "./commands";
import { invokeCommand } from "./invoke";

/** 与 Rust `IntakeTickSummary`（camelCase）逐字一致。 */
export interface IntakeTickSummaryView {
  at: number;
  queued: number;
  duplicates: number;
  judged: number;
  judgeFailed: number;
  judgeDeferred: number;
  autoAccepted: number;
  replied: number;
  errorCount: number;
  errors: string[];
}

const NUMBER_FIELDS = [
  "at",
  "queued",
  "duplicates",
  "judged",
  "judgeFailed",
  "judgeDeferred",
  "autoAccepted",
  "replied",
  "errorCount",
] as const;

export function isIntakeTickSummary(value: unknown): value is IntakeTickSummaryView {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    NUMBER_FIELDS.every((field) => typeof record[field] === "number") &&
    Array.isArray(record.errors) &&
    record.errors.every((item) => typeof item === "string")
  );
}

/** 本进程最近一轮轮询的摘要；还没跑过一轮或形状不对时为 `null`。 */
export async function getIntakeLastReport(): Promise<IntakeTickSummaryView | null> {
  const raw = await invokeCommand<unknown>(CMD.ISSUE_INTAKE_LAST_REPORT);
  return isIntakeTickSummary(raw) ? raw : null;
}
