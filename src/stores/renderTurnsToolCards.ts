import type { ChatSegment, RenderTurn } from "../entities/chat/types";
import { resolveToolIdentity } from "../entities/chat/deferredTool";
import { TOOL_CALL_CANCELLED_META } from "../features/chat/tool-output/cancelledHints";

type RenderToolCall = RenderTurn["toolCalls"][number];

/** `subagent_tool` 是当前工具名；`subagent` 是旧会话落库里的名字。 */
const SUBAGENT_TOOL_NAMES: ReadonlySet<string> = new Set(["subagent_tool", "subagent"]);

/** tool_call 段 → 渲染用的调用；用户中止的一轮里被打断的调用带 `cancelled`（由 streamEnd 写入）。 */
export function toolCallFromSegment(segment: ChatSegment, toolCallId: string): RenderToolCall {
  const call: RenderToolCall = {
    toolCallId,
    ...resolveToolIdentity(segment.toolName ?? "", segment.content),
  };
  if (segment.metadata?.[TOOL_CALL_CANCELLED_META] === true) call.cancelled = true;
  return call;
}

/**
 * 把被拒绝/超时取消/未被认领的安全确认关联到对应的工具调用卡片，标记为 failed。
 *
 * 安全确认被拒绝时工具未执行（后端不会触发 on_tool_end），前端因此收不到
 * tool_result，工具卡片会一直转圈。这里依据审批 id（`{thread}:{tool}:{call_id}`）
 * 末段解析出 tool_call_id 关联；解析不到则回退到同名、尚无产物的最早一次调用。
 *
 * `expired`（应答没被 sidecar 认领）与 `denied` 同等对待：工具同样没有执行，
 * 卡片不能停在转圈，更不能打上 ✓。
 */
export function linkFailedToolCalls(turn: RenderTurn): void {
  type ToolCallEntry = RenderTurn["toolCalls"][number];
  const byId = new Map<string, ToolCallEntry>();
  const byName = new Map<string, ToolCallEntry[]>();
  for (const part of turn.parts) {
    if (part.type !== "tool_call") continue;
    for (const call of part.toolCalls) {
      byId.set(call.toolCallId, call);
      const list = byName.get(call.toolName) ?? [];
      list.push(call);
      byName.set(call.toolName, list);
    }
  }

  for (const part of turn.parts) {
    if (part.type !== "tool_permission") continue;
    if (part.status !== "denied" && part.status !== "expired") continue;
    const callId =
      part.approvalId && part.approvalId.includes(":")
        ? part.approvalId.slice(part.approvalId.lastIndexOf(":") + 1)
        : "";
    let target = callId ? byId.get(callId) : undefined;
    if (!target) {
      const candidates = byName.get(part.toolName) ?? [];
      target = candidates.find((c) => !c.output && !c.failed);
    }
    if (target && !target.output) target.failed = true;
  }
}

/**
 * worker_* 事件已经提供了更完整的子任务状态卡。只要本轮收到 worker_group，
 * 就隐藏同轮通用 subagent 工具卡，避免一次委派在主对话重复表达。
 */
export function suppressDelegationToolCards(turn: RenderTurn): void {
  if (!turn.parts.some((part) => part.type === "worker_group")) return;
  turn.toolCalls = turn.toolCalls.filter((call) => !SUBAGENT_TOOL_NAMES.has(call.toolName));
  const nextParts: RenderTurn["parts"] = [];
  for (const part of turn.parts) {
    if (part.type !== "tool_call") {
      nextParts.push(part);
      continue;
    }
    const toolCalls = part.toolCalls.filter((call) => !SUBAGENT_TOOL_NAMES.has(call.toolName));
    if (toolCalls.length > 0) nextParts.push({ ...part, toolCalls });
  }
  turn.parts = nextParts;
}
