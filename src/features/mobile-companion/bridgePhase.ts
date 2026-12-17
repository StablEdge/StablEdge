/**
 * 对话运行阶段（docs/手机随行配对方案.md §6.2 `Conversation.phase`）：只发状态，不发内容。
 *
 * 从本轮 segments 的尾部推断：等审批 / 提问 → waiting；最后一个是还没出结果的 tool_call
 * → tool（工具名原文，`call_deferred_tool` 解包成真实工具名）；在出正文 → writing；
 * 其余（思考中、刚开始、压缩中）→ thinking。不在运行时为 null。
 */
import type { ChatSegment } from "../../entities/chat/types";

export type MobilePhase = {
  kind: "thinking" | "tool" | "writing" | "waiting";
  tool?: string;
  /** 正在思考的最后约 300 字；只发给打开着这个对话的手机（bridgeThinking.ts）。 */
  tail?: string;
};

/** 同一对话 phase 两次变化之间的最短间隔：工具一个接一个时不必每个都推。 */
export const PHASE_MIN_INTERVAL_MS = 1_000;

const DEFERRED_WRAPPER = "call_deferred_tool";

/** `call_deferred_tool` 的参数里 `name` 才是真实工具；参数还在流式中、JSON 不完整时用正则兜底。 */
export function realToolName(name: string, args: string): string {
  if (name !== DEFERRED_WRAPPER) return name;
  try {
    const parsed = JSON.parse(args) as { name?: unknown };
    if (typeof parsed.name === "string" && parsed.name) return parsed.name;
  } catch {
    const match = /"name"\s*:\s*"([^"]+)"/.exec(args);
    if (match) return match[1];
  }
  return name;
}

export function phaseOf(
  segments: readonly ChatSegment[] | undefined,
  streaming: boolean,
  waiting: boolean,
): MobilePhase | null {
  if (!streaming) return null;
  if (waiting) return { kind: "waiting" };
  const done = new Set<string>();
  const list = segments ?? [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const segment = list[i];
    if (segment.segType === "user") break;
    if (segment.segType === "tool_result" && segment.toolCallId) done.add(segment.toolCallId);
    if (segment.segType === "tool_call") {
      if (segment.toolCallId && done.has(segment.toolCallId)) return { kind: "thinking" };
      const name = segment.toolName || String(segment.metadata?.toolName ?? "");
      return name
        ? { kind: "tool", tool: realToolName(name, segment.content) }
        : { kind: "thinking" };
    }
    if (segment.segType === "assistant_final" && segment.content.trim()) return { kind: "writing" };
    if (segment.segType === "thinking" || segment.segType === "thinking_blocks") {
      return { kind: "thinking" };
    }
  }
  return { kind: "thinking" };
}

// ── 限流：同一对话每秒最多变一次；被压住的变化由下一次 flush 补上 ────────

const shown = new Map<string, { key: string; phase: MobilePhase | null; at: number }>();
let held = false;

/** 返回这次该显示的 phase；变化太快时先沿用上一次的值，并标记需要稍后再刷一次。 */
export function gatePhase(threadId: string, next: MobilePhase | null, now = Date.now()) {
  const key = JSON.stringify(next);
  const last = shown.get(threadId);
  if (!last || last.key === key) {
    if (!last) shown.set(threadId, { key, phase: next, at: now });
    return next;
  }
  // 运行结束（null）不压：手机要立刻知道停了。
  if (next !== null && now - last.at < PHASE_MIN_INTERVAL_MS) {
    held = true;
    return last.phase;
  }
  shown.set(threadId, { key, phase: next, at: now });
  return next;
}

/** 本轮有被压住的 phase 变化：桥据此再排一次 flush。读取后清零。 */
export function takePhaseHeld(): boolean {
  const value = held;
  held = false;
  return value;
}

export function resetPhaseGateForTest(): void {
  shown.clear();
  held = false;
}
