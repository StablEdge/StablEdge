/**
 * 没有结果的工具调用在下一轮历史里的占位结果：参数半截 → 「调用未执行」；流结束收尾打过取消标记 →
 * 「调用被中断」；其余沿用「结果未记录」。参数原串照旧原样回放，不改写。
 */
import { describe, expect, it } from "vitest";
import type { ChatSegment, HistoryEntry } from "../entities/chat/types";
import { TOOL_CALL_CANCELLED_META } from "../features/chat/tool-output/cancelledHints";
import { buildHistoryFromSegments, MISSING_TOOL_RESULT_TEXT } from "./historyBuilder";
import { isPartialToolArgs } from "./historyInterruptedCall";
import {
  INTERRUPTED_PARTIAL_TOOL_RESULT_TEXT,
  INTERRUPTED_TOOL_RESULT_TEXT,
} from "./interruptedTurnConstants";
import { createSegment } from "./renderTurns";

const TID = "thread-int";
const TURN = "turn-assistant-int";
const PARTIAL = '{"action":"create","path":"a.txt","content":"hel';

function turn(call: Partial<ChatSegment>, content: string): ChatSegment[] {
  return [
    createSegment(TID, "turn-user-int", 1, "user", "user", "go"),
    createSegment(TID, TURN, 2, "assistant", "tool_call", content, {
      toolCallId: "c1",
      toolName: "text_file",
      modelIterationId: "it-1",
      ...call,
    }),
  ];
}

function toolEntry(history: HistoryEntry[]): HistoryEntry | undefined {
  return history.find((entry) => entry.type === "tool");
}

describe("被中断的工具调用回放", () => {
  it("参数半截：配「调用未执行」，原串原样保留在 wire_args", () => {
    const history = buildHistoryFromSegments(turn({}, PARTIAL));
    expect(toolEntry(history)?.content).toBe(INTERRUPTED_PARTIAL_TOOL_RESULT_TEXT);
    const ai = history.find((entry) => entry.tool_calls?.length);
    expect(ai?.tool_calls?.[0].wire_args).toBe(PARTIAL);
  });

  it("参数完整但流结束时被打了取消标记：配「调用被中断」", () => {
    const segs = turn({ metadata: { [TOOL_CALL_CANCELLED_META]: true } }, '{"action":"read"}');
    expect(toolEntry(buildHistoryFromSegments(segs))?.content).toBe(INTERRUPTED_TOOL_RESULT_TEXT);
  });

  it("参数完整、没有取消标记：沿用「结果未记录」", () => {
    const segs = turn({}, '{"action":"read"}');
    expect(toolEntry(buildHistoryFromSegments(segs))?.content).toBe(MISSING_TOOL_RESULT_TEXT);
  });

  it("有结果时照旧用真实结果", () => {
    const segs = [
      ...turn({ metadata: { [TOOL_CALL_CANCELLED_META]: true } }, PARTIAL),
      createSegment(TID, TURN, 3, "assistant", "tool_result", "done", { toolCallId: "c1" }),
    ];
    expect(toolEntry(buildHistoryFromSegments(segs))?.content).toBe("done");
  });
});

describe("isPartialToolArgs", () => {
  it("空串与完整对象不算半截；截断、非对象算半截", () => {
    expect(isPartialToolArgs(undefined)).toBe(false);
    expect(isPartialToolArgs("  ")).toBe(false);
    expect(isPartialToolArgs('{"a":1}')).toBe(false);
    expect(isPartialToolArgs(PARTIAL)).toBe(true);
    expect(isPartialToolArgs("[1]")).toBe(true);
    expect(isPartialToolArgs("null")).toBe(true);
  });
});
