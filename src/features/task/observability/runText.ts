/**
 * 宿主写进运行记录的文案翻译（纯函数，`t` 用 `tasks` namespace）。
 *
 * 宿主任务引擎（`src-tauri/src/task_engine/text.rs`）不存成句的中文，`summary`、节点 `summary`
 * 和日志 `message` 存的是一段 JSON 串 `{"textKey","params"?,"code"?}`。约定：
 *
 * - 参数 `nodeType` 翻成节点显示名，作为 `label` 交给文案；
 * - 以 `Key` 结尾的参数本身是文案键，先翻译再去掉后缀交给文案（`sourceKey` → `source`）；
 * - 参数值是同形状的对象时递归翻译（节点失败原因嵌在 `engine.nodeFailed` 里）；
 * - 带 `code` 时显示成 `[code] 文案`。
 *
 * 前端引擎写的、旧记录里的成句文本不是这个形状，原样返回。
 */
import type { ExecutionLogEntry } from "../../../types/workflow";
import { TASK_NODE_LABEL_KEYS } from "../constants";

/** 与 `useTranslation("tasks")` 的 `t` 同形。 */
export type RunTextTranslate = (key: string, options?: Record<string, unknown>) => string;

export interface RunTextValue {
  textKey: string;
  params?: Record<string, unknown>;
  code?: string;
}

const NODE_TYPE_PARAM = "nodeType";
const LABEL_PARAM = "label";
const KEY_PARAM_SUFFIX = "Key";
const JSON_OBJECT_OPEN = "{";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRunTextValue(value: unknown): value is RunTextValue {
  if (!isRecord(value) || typeof value.textKey !== "string" || value.textKey.length === 0) {
    return false;
  }
  if (value.params !== undefined && !isRecord(value.params)) return false;
  return value.code === undefined || typeof value.code === "string";
}

function nodeLabel(nodeType: string, t: RunTextTranslate): string {
  const labelKey = TASK_NODE_LABEL_KEYS[nodeType];
  return labelKey ? t(labelKey) : nodeType;
}

function translateParams(
  params: Record<string, unknown>,
  t: RunTextTranslate,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(params)) {
    if (name === NODE_TYPE_PARAM && typeof value === "string") {
      out[name] = value;
      out[LABEL_PARAM] = nodeLabel(value, t);
    } else if (
      name.endsWith(KEY_PARAM_SUFFIX) &&
      name.length > KEY_PARAM_SUFFIX.length &&
      typeof value === "string"
    ) {
      out[name.slice(0, -KEY_PARAM_SUFFIX.length)] = t(value);
    } else if (isRunTextValue(value)) {
      out[name] = translateValue(value, t);
    } else {
      out[name] = value;
    }
  }
  return out;
}

function translateValue(value: RunTextValue, t: RunTextTranslate): string {
  const text = t(value.textKey, translateParams(value.params ?? {}, t));
  return value.code ? `[${value.code}] ${text}` : text;
}

/** 解析出带键文案；不是这个形状时为 `null`。 */
export function parseRunText(raw: string | null | undefined): RunTextValue | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed.startsWith(JSON_OBJECT_OPEN)) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRunTextValue(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 翻译一段运行记录文案；不是带键形状时原样返回（空值返回空串）。 */
export function translateRunText(raw: string | null | undefined, t: RunTextTranslate): string {
  const value = parseRunText(raw);
  return value ? translateValue(value, t) : (raw ?? "");
}

/** 逐条翻译日志 `message`。 */
export function translateRunLogs(
  logs: readonly ExecutionLogEntry[],
  t: RunTextTranslate,
): ExecutionLogEntry[] {
  return logs.map((entry) => ({ ...entry, message: translateRunText(entry.message, t) }));
}
