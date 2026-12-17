/**
 * 延迟调用：模型用 `call_deferred_tool(name, arguments)` 调用不在工具列表里的工具。
 *
 * 落库与历史重建保留外层调用（模型实际发出的就是它，改了会让下一轮缓存前缀对不上）；
 * 卡片路由、展示、文件刷新一律按解包后的真实工具处理。
 */

export const CALL_DEFERRED_TOOL_NAME = "call_deferred_tool";
export const TOOL_SEARCH_TOOL_NAME = "tool_search";

export interface ToolIdentity {
  toolName: string;
  /** 真实工具的参数 JSON 文本；未解包时为原文。 */
  input: string;
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** 由真实工具还原外层调用的参数（`tool_start` 带 `deferred: true` 且没收到流式入参时用）。 */
export function deferredCallInput(toolName: string, input: string): string {
  return JSON.stringify({ name: toolName, arguments: parseObject(input.trim() || "{}") ?? {} });
}

/** 外层是延迟调用且参数已完整时返回真实工具；流式参数未收全或不合法时原样返回。 */
export function resolveToolIdentity(toolName: string, input: string): ToolIdentity {
  if (toolName !== CALL_DEFERRED_TOOL_NAME) return { toolName, input };
  const outer = parseObject(input.trim());
  const name = typeof outer?.name === "string" ? outer.name.trim() : "";
  if (!outer || !name || name === CALL_DEFERRED_TOOL_NAME || name === TOOL_SEARCH_TOOL_NAME) {
    return { toolName, input };
  }
  const raw = outer.arguments;
  const args = typeof raw === "string" ? parseObject(raw.trim() || "{}") : (raw ?? {});
  if (!args || typeof args !== "object" || Array.isArray(args)) return { toolName, input };
  return { toolName: name, input: JSON.stringify(args) };
}
