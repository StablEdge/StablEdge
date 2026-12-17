/**
 * 从工具入参（JSON 字符串，可能仍在流式拼接中）里取字段的纯函数。
 *
 * 叶子模块：`chatCards/ToolCallCards`（原样转出）与 `chatCards/toolCallLabels` 都用它，
 * 放在这里断开 ToolCallCards → ToolActivityLabel → toolCallLabels → ToolCallCards 的模块循环。
 */

/**
 * 从（可能尚未拼全的流式）工具入参里取字符串字段：先尝试整段 JSON.parse，
 * 失败再退回正则，使 action_name 能在参数流入途中即时显示。
 */
export function extractJsonString(input: string, key: string): string {
  if (!input) return "";
  try {
    const parsed = JSON.parse(input);
    const value = parsed?.[key];
    if (typeof value === "string") return value.trim();
  } catch {
    // 流式入参未闭合，走正则兜底。
  }
  const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  const m = input.match(re);
  if (m) {
    try {
      return (JSON.parse(`"${m[1]}"`) as string).trim();
    } catch {
      return m[1].trim();
    }
  }
  return "";
}
