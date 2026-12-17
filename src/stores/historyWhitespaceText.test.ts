/**
 * 纯空白正文的回放：带 thinking 的迭代原样保留（与轮内 AIMessage 一致），
 * 不带 thinking 或在轮末的跳过；任何情况下这次迭代的 thinking 都不能串到下一条。
 */
import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../entities/chat/types";
import { buildHistoryFromSegments } from "./historyBuilder";

let seq = 0;
function seg(overrides: Partial<ChatSegment>): ChatSegment {
  seq += 1;
  return {
    id: `s${seq}`,
    threadId: "t1",
    turnId: "turn-a",
    seqNo: seq,
    createdAt: 1000 + seq,
    role: "assistant",
    segType: "assistant_final",
    content: "",
    ...overrides,
  };
}

const plan = () => seg({ segType: "plan", content: "计划正文", modelIterationId: "iter-plan" });

describe("纯空白正文", () => {
  it("带 thinking 的中间迭代原样发出空白正文与 reasoning", () => {
    const history = buildHistoryFromSegments([
      seg({ segType: "thinking", content: "想一下", modelIterationId: "iter-1" }),
      seg({ content: "\n\n", modelIterationId: "iter-1" }),
      plan(),
    ]);
    expect(history.map((e) => [e.content, e.additional_kwargs])).toEqual([
      ["\n\n", { reasoning_content: "想一下" }],
      ["计划正文", undefined],
    ]);
  });

  it("不带 thinking 的中间空白正文跳过，且不影响下一条", () => {
    const history = buildHistoryFromSegments([seg({ content: " \n" }), plan()]);
    expect(history.map((e) => e.content)).toEqual(["计划正文"]);
  });

  it("轮末空白回答跳过，它的 thinking 不串到任何条目", () => {
    const history = buildHistoryFromSegments([
      seg({
        segType: "tool_call",
        content: "{}",
        toolCallId: "call-1",
        toolName: "read_file",
        modelIterationId: "iter-1",
      }),
      seg({ segType: "tool_result", content: "ok", toolCallId: "call-1", toolName: "read_file" }),
      seg({ segType: "thinking", content: "收尾想法", modelIterationId: "iter-2" }),
      seg({ content: "\n", modelIterationId: "iter-2" }),
    ]);
    expect(history.map((e) => e.type)).toEqual(["ai", "tool"]);
    expect(history[0].additional_kwargs).toEqual({ reasoning_content: "" });
  });

  it("空白正文后紧跟工具迭代：前一次的 thinking 不挂到工具调用上", () => {
    const history = buildHistoryFromSegments([
      seg({ segType: "thinking", content: "旧想法", modelIterationId: "iter-1" }),
      seg({ content: "\n", modelIterationId: "iter-1" }),
      plan(),
      seg({
        segType: "tool_call",
        content: "{}",
        toolCallId: "call-2",
        toolName: "read_file",
        modelIterationId: "iter-2",
      }),
      seg({ segType: "tool_result", content: "ok", toolCallId: "call-2", toolName: "read_file" }),
    ]);
    const call = history.find((e) => e.tool_calls?.length);
    expect(call?.additional_kwargs).toEqual({ reasoning_content: "" });
    expect(history[0]).toMatchObject({
      content: "\n",
      additional_kwargs: { reasoning_content: "旧想法" },
    });
  });
});
