import { describe, it, expect } from "vitest";
import { buildHistoryFromSegments } from "./historyBuilder";
import type { ChatSegment } from "../entities/chat/types";

function seg(overrides: Partial<ChatSegment>): ChatSegment {
  return {
    id: "s1",
    threadId: "t1",
    turnId: "turn1",
    seqNo: 0,
    createdAt: 1000,
    role: "assistant",
    segType: "assistant_final",
    content: "",
    ...overrides,
  };
}

describe("buildHistoryFromSegments tool rounds", () => {
  it("includes tool calls and results", () => {
    const segments: ChatSegment[] = [
      seg({
        id: "tc1",
        turnId: "turn-a",
        segType: "tool_call",
        content: '{"path":"x"}',
        seqNo: 1,
        createdAt: 1000,
        toolCallId: "call-1",
        toolName: "read_file",
      }),
      seg({
        id: "tr1",
        turnId: "turn-a",
        segType: "tool_result",
        content: "file data",
        seqNo: 2,
        createdAt: 1001,
        toolCallId: "call-1",
        toolName: "read_file",
      }),
    ];
    const history = buildHistoryFromSegments(segments);
    const aiEntry = history.find((h) => h.type === "ai" && h.tool_calls);
    expect(aiEntry).toBeDefined();
    expect(aiEntry!.tool_calls![0].name).toBe("read_file");
    const toolEntry = history.find((h) => h.type === "tool");
    expect(toolEntry).toBeDefined();
    expect(toolEntry!.content).toBe("file data");
  });

  it("按 model_iteration_id 重建多个可裁剪工具回合", () => {
    const segments: ChatSegment[] = [1, 2].flatMap((iteration) => [
      seg({
        id: `tc${iteration}`,
        turnId: "turn-a",
        segType: "tool_call",
        content: "{}",
        seqNo: iteration * 2 - 1,
        createdAt: 1000 + iteration,
        toolCallId: `call-${iteration}`,
        toolName: "read_file",
        modelIterationId: `iter-${iteration}`,
      }),
      seg({
        id: `tr${iteration}`,
        turnId: "turn-a",
        segType: "tool_result",
        content: `result-${iteration}`,
        seqNo: iteration * 2,
        createdAt: 1000 + iteration,
        toolCallId: `call-${iteration}`,
        toolName: "read_file",
        modelIterationId: `iter-${iteration}`,
      }),
    ]);

    const history = buildHistoryFromSegments(segments);
    expect(history.map((entry) => entry.type)).toEqual(["ai", "tool", "ai", "tool"]);
    expect(history[0].tool_calls?.[0].id).toBe("call-1");
    expect(history[2].tool_calls?.[0].id).toBe("call-2");
  });

  it("把调工具前的正文留在同一条 ai 消息上，不搬到轮末", () => {
    const segments: ChatSegment[] = [
      seg({
        id: "a-text",
        turnId: "turn-a",
        segType: "assistant_final",
        content: "先说一句再调工具",
        seqNo: 1,
        createdAt: 1001,
      }),
      seg({
        id: "tc1",
        turnId: "turn-a",
        segType: "tool_call",
        content: "{}",
        seqNo: 2,
        createdAt: 1002,
        toolCallId: "call-1",
        toolName: "read_file",
        modelIterationId: "iter-1",
      }),
      seg({
        id: "tr1",
        turnId: "turn-a",
        segType: "tool_result",
        content: "file data",
        seqNo: 3,
        createdAt: 1003,
        toolCallId: "call-1",
        toolName: "read_file",
        modelIterationId: "iter-1",
      }),
      seg({
        id: "a-final",
        turnId: "turn-a",
        segType: "assistant_final",
        content: "收尾回答",
        seqNo: 4,
        createdAt: 1004,
      }),
    ];

    const history = buildHistoryFromSegments(segments);
    expect(history.map((entry) => entry.type)).toEqual(["ai", "tool", "ai"]);
    expect(history[0].content).toBe("先说一句再调工具");
    expect(history[0].tool_calls?.[0].id).toBe("call-1");
    expect(history[2].content).toBe("收尾回答");
  });

  it("按迭代归属 reasoning，不把整轮思考压在第一次迭代", () => {
    const segments: ChatSegment[] = [1, 2].flatMap((iteration) => [
      seg({
        id: `th${iteration}`,
        turnId: "turn-a",
        segType: "thinking",
        content: `thinking-${iteration}`,
        seqNo: iteration * 3 - 2,
        createdAt: 1000 + iteration * 3,
      }),
      seg({
        id: `tc${iteration}`,
        turnId: "turn-a",
        segType: "tool_call",
        content: "{}",
        seqNo: iteration * 3 - 1,
        createdAt: 1001 + iteration * 3,
        toolCallId: `call-${iteration}`,
        toolName: "read_file",
        modelIterationId: `iter-${iteration}`,
      }),
      seg({
        id: `tr${iteration}`,
        turnId: "turn-a",
        segType: "tool_result",
        content: `result-${iteration}`,
        seqNo: iteration * 3,
        createdAt: 1002 + iteration * 3,
        toolCallId: `call-${iteration}`,
        toolName: "read_file",
        modelIterationId: `iter-${iteration}`,
      }),
    ]);

    const history = buildHistoryFromSegments(segments);
    expect(history[0].additional_kwargs).toEqual({ reasoning_content: "thinking-1" });
    expect(history[2].additional_kwargs).toEqual({ reasoning_content: "thinking-2" });
  });

  it("按迭代回挂 thinking_blocks，即使它落在 tool_call 之后", () => {
    // 思考块随 done 到达，落库时排在本次迭代的 tool_call 之后。按位置认领会挂到
    // 下一次迭代上；漏挂则整条 ai 消息与运行态不一致，触发 cache 前缀漂移。
    const segments: ChatSegment[] = [
      seg({
        id: "tc1",
        turnId: "turn-a",
        segType: "tool_call",
        content: "{}",
        seqNo: 1,
        createdAt: 1001,
        toolCallId: "call-1",
        toolName: "read_file",
        modelIterationId: "iter-1",
      }),
      seg({
        id: "tb1",
        turnId: "turn-a",
        segType: "thinking_blocks",
        content: JSON.stringify([{ type: "thinking", thinking: "**Planning**" }]),
        seqNo: 2,
        createdAt: 1002,
        modelIterationId: "iter-1",
      }),
      seg({
        id: "tr1",
        turnId: "turn-a",
        segType: "tool_result",
        content: "file data",
        seqNo: 3,
        createdAt: 1003,
        toolCallId: "call-1",
        toolName: "read_file",
        modelIterationId: "iter-1",
      }),
      seg({
        id: "tc2",
        turnId: "turn-a",
        segType: "tool_call",
        content: "{}",
        seqNo: 4,
        createdAt: 1004,
        toolCallId: "call-2",
        toolName: "read_file",
        modelIterationId: "iter-2",
      }),
      seg({
        id: "tr2",
        turnId: "turn-a",
        segType: "tool_result",
        content: "more data",
        seqNo: 5,
        createdAt: 1005,
        toolCallId: "call-2",
        toolName: "read_file",
        modelIterationId: "iter-2",
      }),
    ];

    const history = buildHistoryFromSegments(segments);
    // 没有 thinking 段时，reasoning 由思考块原文兜底（运行态 reasoning 就是同一批增量）。
    expect(history[0].additional_kwargs).toEqual({
      reasoning_content: "**Planning**",
      thinking_blocks: [{ type: "thinking", thinking: "**Planning**" }],
    });
    expect(history[2].additional_kwargs).toEqual({ reasoning_content: "" });
  });

  it("没有工具调用的那次迭代，thinking_blocks 挂到轮末回答上", () => {
    const segments: ChatSegment[] = [
      seg({
        id: "tb1",
        turnId: "turn-a",
        segType: "thinking_blocks",
        content: JSON.stringify([{ type: "thinking", thinking: "**Wrapping up**" }]),
        seqNo: 1,
        createdAt: 1001,
        modelIterationId: "iter-1",
      }),
      seg({
        id: "a-final",
        turnId: "turn-a",
        segType: "assistant_final",
        content: "结论如下",
        seqNo: 2,
        createdAt: 1002,
      }),
    ];

    const history = buildHistoryFromSegments(segments);
    expect(history).toHaveLength(1);
    expect(history[0].content).toBe("结论如下");
    expect(history[0].additional_kwargs).toEqual({
      reasoning_content: "**Wrapping up**",
      thinking_blocks: [{ type: "thinking", thinking: "**Wrapping up**" }],
    });
  });

  it("thinking_blocks 内容损坏时当作没有，不炸掉整轮重建", () => {
    const segments: ChatSegment[] = [
      seg({
        id: "tb1",
        turnId: "turn-a",
        segType: "thinking_blocks",
        content: "{ 这不是 JSON",
        seqNo: 1,
        createdAt: 1001,
        modelIterationId: "iter-1",
      }),
      seg({
        id: "a-final",
        turnId: "turn-a",
        segType: "assistant_final",
        content: "结论如下",
        seqNo: 2,
        createdAt: 1002,
      }),
    ];

    const history = buildHistoryFromSegments(segments);
    expect(history).toHaveLength(1);
    expect(history[0].additional_kwargs).toBeUndefined();
  });
});
