import { describe, it, expect } from "vitest";
import {
  sortSegments,
  getNextSeqNo,
  createSegment,
  getToolCallSegmentId,
  mergeRenderToolCall,
  buildRenderTurns,
  buildRenderTurnsIncremental,
  reuseUnchangedRenderTurns,
} from "./renderTurns";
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

describe("sortSegments", () => {
  it("sorts by seqNo first, then createdAt", () => {
    const segments = [
      seg({ id: "a", seqNo: 2, createdAt: 100 }),
      seg({ id: "b", seqNo: 1, createdAt: 200 }),
      seg({ id: "c", seqNo: 1, createdAt: 100 }),
    ];
    const sorted = sortSegments(segments);
    expect(sorted.map((s) => s.id)).toEqual(["c", "b", "a"]);
  });

  it("does not mutate original array", () => {
    const original = [seg({ id: "b", seqNo: 2 }), seg({ id: "a", seqNo: 1 })];
    sortSegments(original);
    expect(original[0].id).toBe("b");
  });
});

describe("buildRenderTurns modelKey", () => {
  it("reads the turn model from the placeholder even after it became a thinking segment", () => {
    const [turn] = buildRenderTurns([
      seg({ id: "a", seqNo: 1, segType: "thinking", content: "hm", metadata: { modelKey: "m1" } }),
      seg({ id: "b", seqNo: 2, content: "answer" }),
    ]);
    expect(turn.modelKey).toBe("m1");
  });

  it("leaves modelKey empty for legacy turns and ignores auto", () => {
    const [legacy] = buildRenderTurns([seg({ content: "x" })]);
    const [auto] = buildRenderTurns([seg({ content: "x", metadata: { modelKey: "auto" } })]);
    expect(legacy.modelKey).toBeUndefined();
    expect(auto.modelKey).toBeUndefined();
  });
});

describe("reuseUnchangedRenderTurns", () => {
  it("keeps historical turn identity while replacing the changed streaming turn", () => {
    const historical = seg({
      id: "history",
      turnId: "history-turn",
      seqNo: 1,
      content: "done",
    });
    const streaming = seg({
      id: "stream",
      turnId: "stream-turn",
      seqNo: 2,
      content: "a",
    });
    const previousSegments = [historical, streaming];
    const previousTurns = buildRenderTurns(previousSegments);
    const nextSegments = [historical, { ...streaming, content: "ab" }];
    const nextTurns = reuseUnchangedRenderTurns(
      previousSegments,
      previousTurns,
      nextSegments,
      buildRenderTurns(nextSegments),
    );

    expect(nextTurns[0]).toBe(previousTurns[0]);
    expect(nextTurns[1]).not.toBe(previousTurns[1]);
    expect(nextTurns[1].finalText).toBe("ab");
  });

  it("incrementally rebuilds only the changed turn", () => {
    const historical = seg({
      id: "history-incremental",
      turnId: "history-incremental-turn",
      seqNo: 1,
      content: "done",
    });
    const streaming = seg({
      id: "stream-incremental",
      turnId: "stream-incremental-turn",
      seqNo: 2,
      content: "a",
    });
    const previousSegments = [historical, streaming];
    const previousTurns = buildRenderTurns(previousSegments);
    const nextTurns = buildRenderTurnsIncremental(previousSegments, previousTurns, [
      historical,
      { ...streaming, content: "ab" },
    ]);

    expect(nextTurns[0]).toBe(previousTurns[0]);
    expect(nextTurns[1]).not.toBe(previousTurns[1]);
    expect(nextTurns[1].finalText).toBe("ab");
  });

  it("keeps all 200 historical turn objects stable during streaming", () => {
    const historical = Array.from({ length: 200 }, (_, index) =>
      seg({
        id: `history-${index}`,
        turnId: `history-turn-${index}`,
        seqNo: index + 1,
        createdAt: index + 1,
        content: `message-${index}`,
      }),
    );
    const streaming = seg({
      id: "stream-200",
      turnId: "stream-turn-200",
      seqNo: 201,
      createdAt: 201,
      content: "a",
    });
    const previousSegments = [...historical, streaming];
    const previousTurns = buildRenderTurns(previousSegments);
    const nextTurns = buildRenderTurnsIncremental(previousSegments, previousTurns, [
      ...historical,
      { ...streaming, content: "ab" },
    ]);

    expect(nextTurns).toHaveLength(201);
    for (let index = 0; index < 200; index += 1) {
      expect(nextTurns[index]).toBe(previousTurns[index]);
    }
    expect(nextTurns[200]).not.toBe(previousTurns[200]);
  });
});

describe("getNextSeqNo", () => {
  it("returns 1 for empty array", () => {
    expect(getNextSeqNo([])).toBe(1);
  });

  it("returns max seqNo + 1", () => {
    expect(getNextSeqNo([seg({ seqNo: 3 }), seg({ seqNo: 7 })])).toBe(8);
  });
});

describe("createSegment", () => {
  it("creates segment with correct fields", () => {
    const s = createSegment("thread-1", "turn-1", 5, "user", "user", "hello");
    expect(s.id).toBe("seg-thread-1-5");
    expect(s.threadId).toBe("thread-1");
    expect(s.turnId).toBe("turn-1");
    expect(s.seqNo).toBe(5);
    expect(s.role).toBe("user");
    expect(s.segType).toBe("user");
    expect(s.content).toBe("hello");
  });

  it("merges extra fields", () => {
    const s = createSegment("t1", "turn1", 1, "assistant", "tool_call", "x", {
      toolCallId: "tc-1",
      toolName: "read_file",
    });
    expect(s.toolCallId).toBe("tc-1");
    expect(s.toolName).toBe("read_file");
  });
});

describe("getToolCallSegmentId", () => {
  it("returns toolCallId when present", () => {
    expect(getToolCallSegmentId(seg({ toolCallId: "tc-abc" }))).toBe("tc-abc");
  });

  it("falls back to turnId:seqNo", () => {
    expect(getToolCallSegmentId(seg({ turnId: "turn-x", seqNo: 3 }))).toBe("turn-x:3");
  });
});

describe("mergeRenderToolCall", () => {
  type TC = { toolCallId: string; toolName: string; input: string; output?: string };
  const base: TC = { toolCallId: "tc1", toolName: "a", input: "old" };

  it("prefers non-empty incoming fields", () => {
    const merged = mergeRenderToolCall(base, {
      toolCallId: "tc1",
      toolName: "b",
      input: "new",
      output: "result",
    });
    expect(merged.toolName).toBe("b");
    expect(merged.input).toBe("new");
    expect(merged.output).toBe("result");
  });

  it("keeps current values when incoming is empty", () => {
    const merged = mergeRenderToolCall(base, {
      toolCallId: "tc1",
      toolName: "",
      input: "",
    });
    expect(merged.toolName).toBe("a");
    expect(merged.input).toBe("old");
  });
});

describe("buildRenderTurns", () => {
  it("returns empty for empty input", () => {
    expect(buildRenderTurns([])).toEqual([]);
  });

  it("renders a recoverable model failure without consuming the summary marker", () => {
    const turns = buildRenderTurns([
      seg({
        id: "summary",
        segType: "summary",
        content: "handoff",
        seqNo: 1,
        metadata: { tokensBefore: 100, tokensAfter: 10 },
      }),
      seg({
        id: "failure",
        segType: "recoverable_model_failure",
        seqNo: 2,
        metadata: {
          modelKey: "",
          source: "agent",
          safeMessage: "模型服务暂时不可用",
        },
      }),
    ]);
    expect(turns[0].parts.map((part) => part.type)).toEqual([
      "compact_marker",
      "recoverable_model_failure",
    ]);
    expect(turns[0].parts[0]).not.toHaveProperty("summaryText");
  });

  it("延迟调用按真实工具渲染，结果仍挂在同一张卡上", () => {
    const outer = JSON.stringify({ name: "office", arguments: { action: "read_content" } });
    const turns = buildRenderTurns([
      seg({
        id: "c",
        segType: "tool_call",
        toolCallId: "c1",
        toolName: "call_deferred_tool",
        content: outer,
        seqNo: 1,
      }),
      seg({
        id: "r",
        segType: "tool_result",
        toolCallId: "c1",
        toolName: "office",
        content: "ok",
        seqNo: 2,
      }),
    ]);
    expect(turns[0].toolCalls).toEqual([
      { toolCallId: "c1", toolName: "office", input: '{"action":"read_content"}', output: "ok" },
    ]);
  });

  it("延迟调用参数未收全时先按外层名显示", () => {
    const turns = buildRenderTurns([
      seg({
        segType: "tool_call",
        toolCallId: "c1",
        toolName: "call_deferred_tool",
        content: '{"name":"off',
      }),
    ]);
    expect(turns[0].toolCalls[0].toolName).toBe("call_deferred_tool");
  });

  it("builds a user turn correctly", () => {
    const segments = [
      seg({
        id: "u1",
        turnId: "turn-u",
        role: "user",
        segType: "user",
        content: "hello",
        seqNo: 1,
        createdAt: 1000,
      }),
    ];
    const turns = buildRenderTurns(segments);
    expect(turns).toHaveLength(1);
    expect(turns[0].role).toBe("user");
    expect(turns[0].userText).toBe("hello");
  });

  it("still renders the reply when a writer puts both roles in one turn id", () => {
    // 宿主写渠道对话时曾把一问一答塞进同一个 turn id：整轮被判成 user turn，回复正文
    // 在库里却渲染不出来。归并键带上角色后这种数据也显示得出来。
    const segments = [
      seg({
        id: "u1",
        turnId: "shared",
        role: "user",
        segType: "user",
        content: "问",
        seqNo: 1,
        createdAt: 1000,
      }),
      seg({
        id: "a1",
        turnId: "shared",
        role: "assistant",
        segType: "assistant_final",
        content: "答",
        seqNo: 2,
        createdAt: 1001,
      }),
    ];
    const turns = buildRenderTurns(segments);
    expect(turns.map((turn) => turn.role)).toEqual(["user", "assistant"]);
    expect(turns[1].finalText).toBe("答");
  });

  it("groups thinking + final into one assistant turn", () => {
    const segments = [
      seg({
        id: "t1",
        turnId: "turn-a",
        segType: "thinking",
        content: "hmm",
        seqNo: 1,
        createdAt: 1000,
      }),
      seg({
        id: "f1",
        turnId: "turn-a",
        segType: "assistant_final",
        content: "answer",
        seqNo: 2,
        createdAt: 1001,
      }),
    ];
    const turns = buildRenderTurns(segments);
    expect(turns).toHaveLength(1);
    expect(turns[0].thinking).toBe("hmm");
    expect(turns[0].finalText).toBe("answer");
    expect(turns[0].parts).toHaveLength(2);
  });

  it("handles tool_call + tool_result pairing", () => {
    const segments = [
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
        content: "file content",
        seqNo: 2,
        createdAt: 1001,
        toolCallId: "call-1",
        toolName: "read_file",
      }),
    ];
    const turns = buildRenderTurns(segments);
    expect(turns).toHaveLength(1);
    expect(turns[0].toolCalls).toHaveLength(1);
    expect(turns[0].toolCalls[0].output).toBe("file content");
  });

  it.each(["subagent_tool", "subagent"])(
    "uses worker cards as the single representation of %s delegation",
    (delegateToolName) => {
      const turns = buildRenderTurns([
        seg({
          id: "delegate-call",
          segType: "tool_call",
          toolCallId: "w1",
          toolName: delegateToolName,
          content: '{"name":"general-purpose","task":"调研"}',
          seqNo: 1,
        }),
        seg({
          id: "other-call",
          segType: "tool_call",
          toolCallId: "c2",
          toolName: "shell_execute",
          content: '{"action_name":"运行检查"}',
          seqNo: 2,
        }),
        seg({
          id: "workers",
          segType: "worker_group",
          seqNo: 3,
          metadata: {
            workerGroup: {
              allDone: false,
              workers: [
                {
                  id: "w1",
                  title: "调研",
                  status: "running",
                  modelKey: "anthropic/claude-sonnet",
                },
              ],
            },
          },
        }),
      ]);

      expect(turns[0].toolCalls.map((call) => call.toolName)).toEqual(["shell_execute"]);
      expect(turns[0].parts).toEqual([
        expect.objectContaining({
          type: "tool_call",
          toolCalls: [expect.objectContaining({ toolName: "shell_execute" })],
        }),
        expect.objectContaining({
          type: "worker_group",
          workerGroup: expect.objectContaining({
            workers: [expect.objectContaining({ modelKey: "anthropic/claude-sonnet" })],
          }),
        }),
      ]);
    },
  );

  it("maps the single-call wire scope into the permission render part", () => {
    const turns = buildRenderTurns([
      seg({
        id: "perm-single",
        turnId: "turn-a",
        segType: "tool_permission",
        content: "",
        seqNo: 1,
        createdAt: 1000,
        metadata: {
          approvalId: "approval-single",
          toolName: "shell_execute",
          toolInput: { command: "pwd" },
          status: "pending",
          approvalScope: "single_call",
        },
      }),
    ]);

    expect(turns[0].parts[0]).toMatchObject({
      type: "tool_permission",
      approvalScope: "single_call",
    });
  });

  it("marks tool call failed when its safety confirmation is denied/cancelled", () => {
    const segments = [
      seg({
        id: "tc1",
        turnId: "turn-a",
        segType: "tool_call",
        content: '{"action_name":"创建空白PPT","action":"create_blank"}',
        seqNo: 1,
        createdAt: 1000,
        toolCallId: "call-1",
        toolName: "office_pptx",
      }),
      seg({
        id: "perm1",
        turnId: "turn-a",
        segType: "tool_permission",
        content: "",
        seqNo: 2,
        createdAt: 1001,
        metadata: {
          approvalId: "t1:office_pptx:call-1",
          toolName: "office_pptx",
          toolInput: { action_name: "创建空白PPT" },
          status: "denied",
        },
      }),
    ];
    const turns = buildRenderTurns(segments);
    expect(turns[0].toolCalls[0].failed).toBe(true);
    expect(turns[0].toolCalls[0].output).toBeUndefined();
  });

  it("does not mark tool call failed when confirmation approved and tool produced output", () => {
    const segments = [
      seg({
        id: "tc1",
        turnId: "turn-a",
        segType: "tool_call",
        content: '{"action_name":"运行脚本","command":"python a.py"}',
        seqNo: 1,
        createdAt: 1000,
        toolCallId: "call-1",
        toolName: "shell_execute",
      }),
      seg({
        id: "perm1",
        turnId: "turn-a",
        segType: "tool_permission",
        content: "",
        seqNo: 2,
        createdAt: 1001,
        metadata: {
          approvalId: "t1:shell_execute:call-1",
          toolName: "shell_execute",
          status: "approved",
        },
      }),
      seg({
        id: "tr1",
        turnId: "turn-a",
        segType: "tool_result",
        content: "done",
        seqNo: 3,
        createdAt: 1002,
        toolCallId: "call-1",
        toolName: "shell_execute",
      }),
    ];
    const turns = buildRenderTurns(segments);
    expect(turns[0].toolCalls[0].failed).toBeUndefined();
    expect(turns[0].toolCalls[0].output).toBe("done");
  });

  it("sorts turns chronologically", () => {
    const segments = [
      seg({
        id: "u1",
        turnId: "turn-u",
        role: "user",
        segType: "user",
        content: "q",
        seqNo: 1,
        createdAt: 2000,
      }),
      seg({
        id: "a1",
        turnId: "turn-a",
        role: "assistant",
        segType: "assistant_final",
        content: "a",
        seqNo: 2,
        createdAt: 3000,
      }),
    ];
    const turns = buildRenderTurns(segments);
    expect(turns[0].role).toBe("user");
    expect(turns[1].role).toBe("assistant");
  });
});
