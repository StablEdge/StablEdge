/**
 * 0091 回归的另一面：助手消息底部的模型标签是历史口径，显示该轮实际应答的模型；
 * 之后在对话里换模型（手动或采纳兜底），已发出的消息标签不跟着变。
 */
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../entities/chat/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("./ChatMarkdown", () => ({
  ChatMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("./AssistantTurnBody", () => ({ AssistantTurnBody: () => null }));
vi.mock("../editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));
vi.mock("../../stores/editorStore", () => ({
  useEditorStore: Object.assign(() => undefined, { getState: () => ({}) }),
}));

import { useModelStore } from "../../stores/modelStore";
import { MessageBubble } from "./MessageBubble";

const TID = "thread-label";

const assistantTurn = (over: Partial<RenderTurn>): RenderTurn => ({
  turnId: "turn-assistant-1",
  role: "assistant",
  createdAt: 1,
  endedAt: 2,
  parts: [],
  toolCalls: [],
  finalText: "好的",
  ...over,
});

beforeEach(() => {
  useModelStore.setState({
    models: [
      { key: "gpt-sol", label: "GPT-6.1 Sol", displayName: "GPT-6.1 Sol" },
      { key: "claude-sonnet", label: "Claude Sonnet", displayName: "Claude Sonnet" },
    ],
    selectedModelKey: "gpt-sol",
    modelByThread: { [TID]: "gpt-sol" },
  });
});

describe("MessageBubble 模型标签", () => {
  it("对话换模型后，已发出消息仍显示当时的模型", () => {
    render(<MessageBubble turn={assistantTurn({ modelKey: "gpt-sol" })} threadId={TID} />);
    expect(screen.getByText("GPT-6.1 Sol")).toBeTruthy();

    act(() => useModelStore.getState().setThreadModel(TID, "claude-sonnet"));
    expect(screen.getByText("GPT-6.1 Sol")).toBeTruthy();
    expect(screen.queryByText("Claude Sonnet")).toBeNull();
  });

  it("兜底应答的轮次显示实际应答的模型", () => {
    render(
      <MessageBubble
        turn={assistantTurn({ modelKey: "gpt-sol", respondedModelKey: "claude-sonnet" })}
        threadId={TID}
      />,
    );
    expect(screen.getByText("Claude Sonnet")).toBeTruthy();
    expect(screen.queryByText("GPT-6.1 Sol")).toBeNull();
  });

  it("窄栏里模型名截断、悬停看全名，时间和耗时不换行不收缩（U-08）", () => {
    render(
      <MessageBubble
        turn={assistantTurn({ modelKey: "gpt-sol", createdAt: 1_000, endedAt: 74_000 })}
        threadId={TID}
      />,
    );
    const name = screen.getByText("GPT-6.1 Sol");
    expect(name.className).toContain("truncate");
    expect(name.getAttribute("title")).toBe("GPT-6.1 Sol");
    const duration = screen.getByText("message.durationMinutesSeconds");
    const timeSpan = duration.parentElement;
    expect(timeSpan?.className).toContain("whitespace-nowrap");
    expect(timeSpan?.className).toContain("shrink-0");
  });
});
