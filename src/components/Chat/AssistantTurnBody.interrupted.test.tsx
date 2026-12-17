import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../stores/chatStore";

const toolBlock = vi.hoisted(() => vi.fn((_props: { turnEnded?: boolean }) => null));

vi.mock("./chatCards", () => ({
  TodoListCard: () => null,
  AskQuestionCard: () => null,
  ToolPermissionCard: () => null,
  ToolCallBlock: toolBlock,
  WorkerGroupCard: () => null,
  CompactStatusCard: () => null,
  CompactDoneCard: () => null,
  RecoverableModelFailureCard: () => null,
}));

import { AssistantTurnBody } from "./AssistantTurnBody";

const TURN: RenderTurn = {
  turnId: "turn-1",
  role: "assistant",
  createdAt: 1,
  endedAt: 1,
  parts: [
    {
      type: "tool_call",
      seqNo: 1,
      toolCalls: [{ toolCallId: "c1", toolName: "terminal", input: "{}" }],
    },
  ],
  toolCalls: [],
};

function lastTurnEnded(): boolean | undefined {
  return toolBlock.mock.calls.at(-1)?.[0].turnEnded;
}

beforeEach(() => {
  toolBlock.mockClear();
});

describe("AssistantTurnBody 把轮次是否结束传给工具卡", () => {
  it("对话页（markInterruptedTools）：流式中不算结束，流结束后算结束", () => {
    const { rerender } = render(<AssistantTurnBody turn={TURN} isStreaming markInterruptedTools />);
    expect(lastTurnEnded()).toBe(false);
    rerender(<AssistantTurnBody turn={TURN} isStreaming={false} markInterruptedTools />);
    expect(lastTurnEnded()).toBe(true);
  });

  it("拿不到轮次状态的调用方（不传 markInterruptedTools）保持旧判定", () => {
    render(<AssistantTurnBody turn={TURN} foldProcess={false} />);
    expect(lastTurnEnded()).toBe(false);
  });
});
