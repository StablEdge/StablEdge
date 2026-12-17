/**
 * 运行轨迹的展示辅助：值类型推断、单行预览、以及把步骤输出摊平成
 * 「变量清单」（对齐 Dify variable inspector 的最小形态——每个
 * `{{nodeId.portId}}` 一行，带类型与值预览，可直接复制引用）。
 *
 * 类型名是技术标识（string / object / array …），不进 i18n。
 */
import type { ExecutionLogEntry } from "../../../types/workflow";
import type { TaskRunStatus } from "../types";
import type { TaskRunStep, TaskRunStepStatus } from "./runTrace";

/**
 * 步骤状态 → 运行记录状态：复用 `RUN_STATUS_META` 的文案与配色，不再为面板
 * 另造一套状态词（引擎说 success / error，记录侧叫 succeeded / failed）。
 */
export const STEP_STATUS_TO_RUN_STATUS: Record<TaskRunStepStatus, TaskRunStatus> = {
  running: "running",
  success: "succeeded",
  error: "failed",
  timeout: "timeout",
  cancelled: "cancelled",
  skipped: "skipped",
};

export type RunValueType =
  | "string"
  | "number"
  | "boolean"
  | "object"
  | "array"
  | "null"
  | "undefined";

export interface TaskRunVariable {
  /** 可直接粘进配置的引用写法。 */
  ref: string;
  nodeId: string;
  portId: string;
  /** 产出该变量的步骤序号（同一节点多轮执行取最后一轮）。 */
  seq: number;
  label: string;
  type: RunValueType;
  preview: string;
}

/** 变量清单里单个值的预览长度；步骤面板的 JSON 折叠阈值另算。 */
export const VALUE_PREVIEW_MAX_CHARS = 160;

export function inferValueType(value: unknown): RunValueType {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return "array";
  const kind = typeof value;
  if (kind === "string" || kind === "number" || kind === "boolean") return kind;
  return "object";
}

/** 单行预览：折掉换行、超长截断，用于表格式列表。 */
export function previewValue(value: unknown, maxChars = VALUE_PREVIEW_MAX_CHARS): string {
  const text = stringifyValue(value);
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= maxChars ? flat : `${flat.slice(0, maxChars - 1)}…`;
}

/** 多行 JSON：用于步骤展开后的输入 / 输出详情。 */
export function stringifyValue(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function formatDurationMs(durationMs: number | null): string {
  if (durationMs === null) return "—";
  if (durationMs < 1000) return `${durationMs}ms`;
  return `${(durationMs / 1000).toFixed(1)}s`;
}

/**
 * 把所有步骤的输出摊平成变量清单。同一 `{{nodeId.portId}}` 被多轮执行覆盖时
 * 保留最后一轮的值（与运行期「后写覆盖」一致），整体按步骤序号排列。
 */
export function traceVariables(steps: TaskRunStep[]): TaskRunVariable[] {
  const byRef = new Map<string, TaskRunVariable>();
  for (const step of steps) {
    for (const [portId, value] of Object.entries(step.outputs)) {
      const ref = `{{${step.nodeId}.${portId}}}`;
      byRef.set(ref, {
        ref,
        nodeId: step.nodeId,
        portId,
        seq: step.seq,
        label: step.label,
        type: inferValueType(value),
        preview: previewValue(value),
      });
    }
  }
  return [...byRef.values()].sort((a, b) => a.seq - b.seq || a.portId.localeCompare(b.portId));
}

/** 单节点输出预览上限；超出后截断并打 `…` 标记。 */
export const NODE_OUTPUTS_PREVIEW_MAX_CHARS = 8 * 1024;

/** 整次运行日志 JSON 上限。 */
export const RUN_LOGS_MAX_CHARS = 64 * 1024;

export function clipPersistedText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1)}…`;
}

export function persistOutputsPreview(outputs: Record<string, unknown>): string | null {
  if (Object.keys(outputs).length === 0) return null;
  return clipPersistedText(stringifyValue(outputs), NODE_OUTPUTS_PREVIEW_MAX_CHARS);
}

export function persistLogsJson(logs: ExecutionLogEntry[]): string | null {
  if (logs.length === 0) return null;
  try {
    return clipPersistedText(JSON.stringify(logs), RUN_LOGS_MAX_CHARS);
  } catch {
    return null;
  }
}
