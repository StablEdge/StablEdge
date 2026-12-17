/**
 * gate 拒绝的工具调用：实时（流式拿到结果）与历史回放（从落库段重建）走同一个 `getToolStatus`，
 * 两条路径都判「失败」；同样字样不在开头时两条路径都判「成功」。
 */
import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { GATE_DENIED_CODES } from "../../../features/chat/tool-output/constants";
import { buildRenderTurns } from "../../../stores/renderTurns";
import { TOOL_STATUS_FAILED, TOOL_STATUS_SUCCESS } from "../constants";
import { getToolStatus } from "./toolCallLabels";

const CALL_ID = "call-gate";
const TOOL_NAME = "terminal";

function seg(overrides: Partial<ChatSegment>): ChatSegment {
  return {
    id: "s1",
    threadId: "t1",
    turnId: "turn-a",
    seqNo: 0,
    createdAt: 1000,
    role: "assistant",
    segType: "assistant_final",
    content: "",
    ...overrides,
  };
}

/** 落库的一对 tool_call / tool_result 重建出的工具卡数据。 */
function replayedCall(output: string) {
  const [turn] = buildRenderTurns([
    seg({
      id: "tc",
      seqNo: 1,
      segType: "tool_call",
      content: '{"action":"execute","command":"git status"}',
      toolCallId: CALL_ID,
      toolName: TOOL_NAME,
    }),
    seg({
      id: "tr",
      seqNo: 2,
      createdAt: 1001,
      segType: "tool_result",
      content: output,
      toolCallId: CALL_ID,
      toolName: TOOL_NAME,
    }),
  ]);
  const call = turn.toolCalls.find((item) => item.toolCallId === CALL_ID);
  if (!call) throw new Error("回放没有重建出工具调用");
  return call;
}

describe("gate 拒绝码：实时与历史回放判定一致", () => {
  it.each(GATE_DENIED_CODES)("%s 开头：两条路径都判失败", (code) => {
    const output = `${code}: 受任务约束的会话不能执行（oneshot）`;
    const replayed = replayedCall(output);
    expect(replayed.output).toBe(output);
    expect(getToolStatus(output, undefined)).toBe(TOOL_STATUS_FAILED);
    expect(getToolStatus(replayed.output, replayed.failed, true)).toBe(TOOL_STATUS_FAILED);
  });

  it.each(GATE_DENIED_CODES)("%s 在正文中间：两条路径都判成功", (code) => {
    const output = `[exit_code: 0]\nsrc/codes.rs:1 ${code}: 只是搜索命中`;
    const replayed = replayedCall(output);
    expect(getToolStatus(output, undefined)).toBe(TOOL_STATUS_SUCCESS);
    expect(getToolStatus(replayed.output, replayed.failed, true)).toBe(TOOL_STATUS_SUCCESS);
  });
});
