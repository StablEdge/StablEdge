import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { RenderTurn } from "../../entities/chat/types";

vi.mock("../../stores/chatStore", () => ({
  useChatStore: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      modeByThread: {},
      activeThreadId: "thread-1",
      hasVisibleAiOutput: () => true,
      ensureThreadHydrated: vi.fn(async () => undefined),
      withdrawTurn: vi.fn(),
      branchAndResend: vi.fn(),
      stopStreaming: vi.fn(),
      isStreaming: false,
      setThreadMode: vi.fn(),
    };
    return selector ? selector(state) : state;
  },
}));

vi.mock("../../stores/modelStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/modelStore")>()),
  useModelStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      selectedModelKey: "",
      effortByModel: {},
      enableThinking: true,
      setEnableThinking: vi.fn(),
      models: [],
    }),
}));

vi.mock("../../platform/dialog", () => ({
  pickFilePaths: vi.fn(),
}));

const copyTextMock = vi.hoisted(() => vi.fn(async (_text: string) => true));
vi.mock("./messageText", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./messageText")>()),
  copyText: copyTextMock,
}));

import { MessageActions } from "./MessageActions";
import { UserMessageBubble } from "./UserMessageBubble";

const RAW_TEXT = "{quote}上一段回答{/quote}\n请把 <file:D:\\a\\b.md> 整理成表格";

function userTurn(userText: string): RenderTurn {
  return {
    turnId: "turn-user",
    role: "user",
    createdAt: 1,
    endedAt: 1,
    userText,
    parts: [],
    toolCalls: [],
  };
}

describe("UserMessageBubble 复制按钮（0082）", () => {
  it("点击复制写入发送时的原文，并切换为已复制", async () => {
    copyTextMock.mockClear();
    render(<UserMessageBubble turn={userTurn(RAW_TEXT)} />);
    const button = screen.getByTestId("user-message-copy");
    expect(button).toHaveAttribute("title", "actions.copy");

    fireEvent.click(button);

    expect(copyTextMock).toHaveBeenCalledWith(RAW_TEXT);
    await waitFor(() => expect(button).toHaveAttribute("title", "actions.copied"));
  });

  it("点击复制不进入气泡编辑态", () => {
    const { container } = render(<UserMessageBubble turn={userTurn("请继续实现")} />);
    fireEvent.click(screen.getByTestId("user-message-copy"));
    expect(container.querySelector('[contenteditable="true"]')).not.toBeInTheDocument();
  });

  it("空消息时复制按钮禁用", () => {
    render(<UserMessageBubble turn={userTurn("   ")} />);
    expect(screen.getByTestId("user-message-copy")).toBeDisabled();
  });

  it("与助手消息的复制按钮样式一致", () => {
    render(<UserMessageBubble turn={userTurn("请继续实现")} />);
    const userButton = screen.getByTestId("user-message-copy");
    const { container } = render(<MessageActions text="助手回复" />);
    const assistantButton = container.querySelector('[title="actions.copy"]');
    expect(assistantButton).not.toBeNull();
    expect(assistantButton?.className).toBe(userButton.className);
  });
});
