/**
 * 从 `plugin_worker` 工具结果里取宿主写入的暂停卡片信息。宿主已经把插件 output 的
 * `control` 换成 `{ state, step, action, card_id }`，这里仍按不可信数据宽松解析、一律
 * fail closed：任何一步对不上就不画卡片；output 顶层的其他字段（插件或外部窗口给的文本）不读。
 */
import {
  CONTROL_FIELD,
  PLUGIN_CARD_ID_MAX_CHARS,
  PLUGIN_CONTROL_ACTION_MAX_CHARS,
  PLUGIN_CONTROL_ACTION_PATTERN,
  RESULT_JSON_FIELD,
  STATE_PAUSED,
  TOOL_NAME_PLUGIN_WORKER,
} from "./constants";

export interface PausedControl {
  cardId: string;
  step: number | null;
  action: string | null;
}

function parseObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function cleanStep(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function cleanAction(value: unknown): string | null {
  if (typeof value !== "string" || value.length > PLUGIN_CONTROL_ACTION_MAX_CHARS) return null;
  return PLUGIN_CONTROL_ACTION_PATTERN.test(value) ? value : null;
}

export function parsePausedControl(toolName: string, output?: string): PausedControl | null {
  if (toolName !== TOOL_NAME_PLUGIN_WORKER) return null;
  const result = parseObject(output);
  const pluginOutput = parseObject(result?.[RESULT_JSON_FIELD]);
  const control = pluginOutput?.[CONTROL_FIELD];
  if (!control || typeof control !== "object" || Array.isArray(control)) return null;
  const fields = control as Record<string, unknown>;
  const cardId = fields.card_id;
  if (fields.state !== STATE_PAUSED || typeof cardId !== "string") return null;
  if (!cardId || cardId.length > PLUGIN_CARD_ID_MAX_CHARS) return null;
  return { cardId, step: cleanStep(fields.step), action: cleanAction(fields.action) };
}
