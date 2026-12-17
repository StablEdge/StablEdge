// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../../stores/chatStore";
import { THINK_COLLAPSE_HOLD_MS } from "./useLazyMount";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../../components/Chat/ChatMarkdown", () => ({
  ChatMarkdown: ({ content }: { content: string }) => (
    <div data-testid="chat-markdown">{content}</div>
  ),
}));

vi.mock("../../../components/Chat/chatCards", () => ({
  TodoListCard: () => null,
  AskQuestionCard: () => null,
  ToolPermissionCard: () => null,
  ToolCallBlock: () => <div data-testid="tool-block" />,
  PlanCard: () => null,
  WorkerGroupCard: () => null,
  CompactStatusCard: () => null,
  CompactDoneCard: () => null,
  RecoverableModelFailureCard: () => null,
}));

import { AssistantTurnBody } from "../../../components/Chat/AssistantTurnBody";

type Part = RenderTurn["parts"][number];

const THOUGHT = "先读一下配置文件再决定";

function turnOf(parts: Part[]): RenderTurn {
  return {
    turnId: "turn-think",
    role: "assistant",
    createdAt: 1,
    endedAt: 1,
    parts,
    toolCalls: [],
  };
}

function thinking(seqNo: number): Part {
  return { type: "thinking", seqNo, content: THOUGHT } as Part;
}

function readTool(seqNo: number): Part {
  return {
    type: "tool_call",
    seqNo,
    toolCalls: [
      {
        toolCallId: `read-${seqNo}`,
        toolName: "text_file",
        input: JSON.stringify({ action: "read", path: "a.txt" }),
      },
    ],
  } as Part;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("思考后接探索类工具", () => {
  it("流式中工具到来，已点开的思考块不被吸进探索折叠、内容仍可见", () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <AssistantTurnBody turn={turnOf([thinking(1)])} isStreaming foldProcess={false} />,
    );
    const title = screen.getByText("tool.thinkingActive");
    fireEvent.click(title);
    expect(screen.getByTestId("chat-markdown")).toHaveTextContent(THOUGHT);

    rerender(
      <AssistantTurnBody
        turn={turnOf([thinking(1), readTool(2)])}
        isStreaming
        foldProcess={false}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(THINK_COLLAPSE_HOLD_MS);
    });

    expect(screen.getByText("tool.thinking")).toBeInTheDocument();
    expect(screen.getByTestId("chat-markdown")).toHaveTextContent(THOUGHT);
    expect(screen.getByText("tool.exploring")).toBeInTheDocument();
  });

  it("历史轮次仍把前导思考并进探索折叠", () => {
    render(<AssistantTurnBody turn={turnOf([thinking(1), readTool(2)])} foldProcess={false} />);

    // 收起后的探索标题带「N 个工具 · M 段推理」摘要。
    expect(screen.getByText("tool.exploreSummary")).toBeInTheDocument();
    expect(screen.queryByText("tool.thinking")).not.toBeInTheDocument();
  });
});
