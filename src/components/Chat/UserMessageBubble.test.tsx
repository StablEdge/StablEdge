import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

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

// 只替换 store hook，`resolveModelEffort` 等纯函数用真实实现（importOriginal），
// 否则组件每新用一个导出，这里就要跟着补一个手写 stub。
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

import { UserMessageBubble } from "./UserMessageBubble";
import { USER_BUBBLE_SURFACE_ATTR } from "../../features/chat/question-nav/jumpTarget";

function userTurn(): RenderTurn {
  return {
    turnId: "turn-user",
    role: "user",
    createdAt: 1,
    endedAt: 1,
    userText: "请继续实现",
    parts: [],
    toolCalls: [],
  };
}

describe("UserMessageBubble", () => {
  it("非编辑态不显示用户消息底部时间与按钮组", () => {
    const { container } = render(<UserMessageBubble turn={userTurn()} />);
    expect(screen.getByText("请继续实现")).toBeInTheDocument();
    expect(container.querySelector(".bg-user-message")).toBeInTheDocument();
    expect(container.querySelector('[title="复制"]')).not.toBeInTheDocument();
    expect(container.querySelector(".text-fg-subtle.select-none")).not.toBeInTheDocument();
  });

  it("存在置顶 PlanCard 时切换为带边框的实底卡片", () => {
    const { container } = render(<UserMessageBubble turn={userTurn()} hasPinnedPlan />);
    const card = container.querySelector(".border.border-line");
    expect(card).toBeInTheDocument();
    expect(card).toHaveClass("bg-user-message");
  });

  it("圆角面板带面板标记：导航跳转只给它换底色（不含下方复制 / 分享行），圆角跟随面板", () => {
    const { container } = render(<UserMessageBubble turn={userTurn()} />);
    const surface = container.querySelector(`[${USER_BUBBLE_SURFACE_ATTR}]`);
    expect(surface).toHaveClass("bg-user-message", "rounded-bubble");
    expect(container.querySelectorAll(`[${USER_BUBBLE_SURFACE_ATTR}]`)).toHaveLength(1);
  });
});
