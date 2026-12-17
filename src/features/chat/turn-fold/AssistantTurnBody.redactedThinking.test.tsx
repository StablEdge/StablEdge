// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../../stores/chatStore";
import { THINKING_REDACTED_PART_TYPE } from "../../../entities/chat/thinkingBlocks";
import { buildTurnSegments } from "./foldPlan";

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
import { REDACTED_THINKING_TEST_ID } from "../../../components/Chat/MessageRenderBlocks";

type Part = RenderTurn["parts"][number];

const REDACTED_KEY = "tool.thinkingRedacted";

function turnOf(parts: Part[]): RenderTurn {
  return {
    turnId: "turn-redacted",
    role: "assistant",
    createdAt: 1,
    endedAt: 1,
    parts,
    toolCalls: [],
  };
}

const redacted = (seqNo: number): Part => ({ type: THINKING_REDACTED_PART_TYPE, seqNo });
const output = (seqNo: number, content: string): Part => ({ type: "output", seqNo, content });
const writeTool = (seqNo: number): Part => ({
  type: "tool_call",
  seqNo,
  toolCalls: [{ toolCallId: `w-${seqNo}`, toolName: "terminal", input: "{}", output: "ok" }],
});

describe("思考已隐藏占位", () => {
  it("隐藏思考显示占位文案，不出可展开的思考框", () => {
    render(
      <AssistantTurnBody turn={turnOf([redacted(1), output(2, "答案")])} foldProcess={false} />,
    );
    expect(screen.getByTestId(REDACTED_THINKING_TEST_ID)).toHaveTextContent(REDACTED_KEY);
    expect(screen.queryByText("tool.thinking")).toBeNull();
  });

  it("只有正文（仅签名块不产生 part）时不出思考框也不出占位", () => {
    render(<AssistantTurnBody turn={turnOf([output(1, "答案")])} foldProcess={false} />);
    expect(screen.queryByTestId(REDACTED_THINKING_TEST_ID)).toBeNull();
    expect(screen.queryByText("tool.thinking")).toBeNull();
  });

  it("只有占位时本轮仍算有可见内容", () => {
    render(<AssistantTurnBody turn={turnOf([redacted(1)])} foldProcess={false} />);
    expect(screen.getByTestId(REDACTED_THINKING_TEST_ID)).toBeInTheDocument();
  });

  it("紧贴工具调用的占位随过程一起收进执行过程折叠", () => {
    const segments = buildTurnSegments([redacted(1), writeTool(2), output(3, "答案")]);
    expect(segments.map((segment) => segment.kind)).toEqual(["fold", "parts"]);
    expect(segments[0].parts.map((part) => part.type)).toEqual([
      THINKING_REDACTED_PART_TYPE,
      "tool_call",
    ]);
  });
});
