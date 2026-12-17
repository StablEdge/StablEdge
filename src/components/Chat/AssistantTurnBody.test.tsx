import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../stores/chatStore";

vi.mock("./chatCards", () => ({
  TodoListCard: () => null,
  AskQuestionCard: () => null,
  ToolPermissionCard: () => null,
  ToolCallBlock: () => null,
  PlanCard: () => null,
  WorkerGroupCard: () => null,
  CompactStatusCard: () => null,
  CompactDoneCard: () => null,
  RecoverableModelFailureCard: () => null,
}));

import { AssistantTurnBody } from "./AssistantTurnBody";

function assistantTurn(parts: RenderTurn["parts"]): RenderTurn {
  return {
    turnId: "turn-vision",
    role: "assistant",
    createdAt: 1,
    endedAt: 1,
    parts,
    toolCalls: [],
  };
}

describe("AssistantTurnBody streaming visibility", () => {
  it("shows the status fallback before native multimodal output arrives", () => {
    render(
      <AssistantTurnBody
        turn={assistantTurn([])}
        isStreaming
        emptyStreamingFallback={<span>正在思考</span>}
      />,
    );

    expect(screen.getByText("正在思考")).toBeInTheDocument();
  });

  it("keeps the status visible while only a dedicated-card tool placeholder exists", () => {
    render(
      <AssistantTurnBody
        turn={assistantTurn([
          {
            type: "tool_call",
            seqNo: 1,
            toolCalls: [
              {
                toolCallId: "todo",
                toolName: "todo_write",
                input: '{"todos":[]}',
              },
            ],
          },
        ])}
        isStreaming
        emptyStreamingFallback={<span>正在执行</span>}
      />,
    );

    expect(screen.getByText("正在执行")).toBeInTheDocument();
  });

  const thinking = {
    type: "thinking",
    seqNo: 1,
    content: "先想一想",
  } as RenderTurn["parts"][number];
  const finishedTool = {
    type: "tool_call",
    seqNo: 2,
    toolCalls: [{ toolCallId: "t1", toolName: "shell", input: "{}", output: "ok" }],
  } as RenderTurn["parts"][number];

  it("思考之后已有工具调用时，思考不再标为进行中，末尾显示等待下一步", () => {
    render(
      <AssistantTurnBody
        turn={assistantTurn([thinking, finishedTool])}
        isStreaming
        emptyStreamingFallback={<span>等待下一步</span>}
      />,
    );

    expect(screen.getByText("等待下一步")).toBeInTheDocument();
    expect(screen.queryByText("tool.thinkingActive")).not.toBeInTheDocument();
  });

  it("工具仍在执行时不叠加等待提示", () => {
    const runningTool = {
      ...finishedTool,
      toolCalls: [{ toolCallId: "t1", toolName: "shell", input: "{}" }],
    } as RenderTurn["parts"][number];
    render(
      <AssistantTurnBody
        turn={assistantTurn([thinking, runningTool])}
        isStreaming
        emptyStreamingFallback={<span>等待下一步</span>}
      />,
    );

    expect(screen.queryByText("等待下一步")).not.toBeInTheDocument();
  });

  it("思考是最后一段时仍是进行中，不显示等待提示", () => {
    render(
      <AssistantTurnBody
        turn={assistantTurn([thinking])}
        isStreaming
        emptyStreamingFallback={<span>等待下一步</span>}
      />,
    );

    expect(screen.queryByText("等待下一步")).not.toBeInTheDocument();
  });
});
