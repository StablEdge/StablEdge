/**
 * 「探索」类工具段的判定（纯函数，不依赖渲染组件）：MessageRenderBlocks 的探索折叠与手机随行
 * （features/mobile-companion/processItems.ts）共用。
 */
import type { RenderTurn } from "../../entities/chat/renderTypes";
import { EXPLORATION_TOOL_NAMES } from "./constants";
import { isScreenshotToolCall } from "./chatCards/toolImages";

type RenderPart = RenderTurn["parts"][number];

/**
 * 是否为「探索」类工具段落：本段所有工具调用都属于只读 / 浏览类
 * （见 `EXPLORATION_TOOL_NAMES`）。这类段落会与相邻思考合并进「探索」折叠块。
 */
export function isExplorationToolPart(
  part: RenderPart,
): part is Extract<RenderPart, { type: "tool_call" }> {
  const isExplorationCall = (call: { toolName: string; input: string }) => {
    // 截图的产物是给用户看的图片，折进「探索」里就没人看得到；它单独成卡直接可见。
    if (isScreenshotToolCall(call.toolName, call.input)) return false;
    if (EXPLORATION_TOOL_NAMES.has(call.toolName)) return true;
    let parsed: { action?: unknown };
    try {
      parsed = JSON.parse(call.input) as { action?: unknown };
    } catch {
      return false;
    }
    const action = typeof parsed.action === "string" ? parsed.action : "";
    if (call.toolName === "text_file") return action === "read" || action === "search";
    if (call.toolName === "memory") return ["read", "search", "get"].includes(action);
    if (call.toolName === "office") {
      return ["read_content", "inspect_layout", "list_versions"].includes(action);
    }
    return false;
  };
  return (
    part.type === "tool_call" &&
    part.toolCalls.length > 0 &&
    part.toolCalls.every(isExplorationCall)
  );
}

type ToolCallPart = Extract<RenderPart, { type: "tool_call" }>;

/**
 * 把相邻的探索工具段（中间没有思考 / 说明文字）合成一段，供「探索」折叠渲染：
 * 读、搜交替落在不同段里时也能进同一个「勘阅」组，而不是每段各自成行。
 * 合并段沿用第一段的 seqNo（渲染 key 稳定）；其它段原样保留。
 */
export function mergeAdjacentExplorationToolParts(parts: readonly RenderPart[]): RenderPart[] {
  const merged: RenderPart[] = [];
  for (const part of parts) {
    const last = merged[merged.length - 1];
    if (last && isExplorationToolPart(last) && isExplorationToolPart(part)) {
      const combined: ToolCallPart = { ...last, toolCalls: [...last.toolCalls, ...part.toolCalls] };
      merged[merged.length - 1] = combined;
      continue;
    }
    merged.push(part);
  }
  return merged;
}
