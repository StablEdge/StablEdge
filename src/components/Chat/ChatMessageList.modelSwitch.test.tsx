import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../stores/chatStore";
import { MODEL_SWITCH_DIVIDER_ATTR } from "../../features/chat/question-nav/jumpTarget";

vi.mock("./useQuestionNav", () => ({
  useQuestionNav: () => ({
    questions: [],
    visible: false,
    activeIdx: 0,
    navRef: { current: null },
    scrollToQuestion: vi.fn(),
  }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../stores/uiPreferencesStore", () => ({
  useUiPreferences: Object.assign(
    (selector: (state: { values: Record<string, string> }) => unknown) => selector({ values: {} }),
    { subscribe: () => () => {}, getState: () => ({ values: {} }) },
  ),
}));
vi.mock("../../stores/modelStore", () => ({
  useModelStore: (
    selector: (state: { models: Array<{ key: string; displayName: string }> }) => unknown,
  ) =>
    selector({
      models: [
        { key: "deepseek", displayName: "DeepSeek V4.1 Flash" },
        { key: "opus", displayName: "Opus 5.5" },
      ],
    }),
}));
vi.mock("./ChatEmptyState", () => ({ ChatEmptyState: () => <div>empty</div> }));
vi.mock("./MessageBubble", () => ({
  MessageBubble: ({ turn }: { turn: RenderTurn }) => (
    <div>{turn.role === "user" ? turn.userText : (turn.finalText ?? "Thinking…")}</div>
  ),
}));
vi.mock("./chatCards", () => ({ PlanCard: () => null }));
vi.mock("./ForkOriginDivider", () => ({
  ForkOriginDivider: () => null,
  useThreadForkOrigin: () => null,
}));

import { ChatMessageList } from "./ChatMessageList";

const turns: RenderTurn[] = [
  {
    turnId: "u1",
    role: "user",
    createdAt: 1,
    endedAt: 1,
    userText: "上一段问题",
    parts: [],
    toolCalls: [],
  },
  {
    turnId: "a1",
    role: "assistant",
    createdAt: 2,
    endedAt: 3,
    modelKey: "deepseek",
    finalText: "上一段回答",
    parts: [],
    toolCalls: [],
  },
  {
    turnId: "u2",
    role: "user",
    createdAt: 4,
    endedAt: 4,
    userText: "切换模型后的问题",
    parts: [],
    toolCalls: [],
  },
  {
    turnId: "a2",
    role: "assistant",
    createdAt: 5,
    endedAt: 5,
    modelKey: "opus",
    parts: [],
    toolCalls: [],
  },
];

function renderList() {
  return render(
    <ChatMessageList
      compact={false}
      turns={turns}
      isStreaming
      currentStreamingTurnId="a2"
      threadId="thread-1"
      hasMoreHistory={false}
      onLoadMoreHistory={vi.fn()}
      scrollContainerRef={{ current: null }}
      contentWrapRef={{ current: null }}
      messagesEndRef={{ current: null }}
      showScrollBtn={false}
      resumeAutoScroll={vi.fn()}
      onFillInput={vi.fn()}
      onQuoteMessage={vi.fn()}
      onExecutePlan={vi.fn()}
      onRevisePlan={vi.fn()}
    />,
  );
}

describe("ChatMessageList 模型切换分割线", () => {
  it("流式 Thinking 阶段也在新模型对应的用户消息前显示分割线", () => {
    const { container } = renderList();
    const divider = screen.getByTestId("model-switch-divider");
    const round = container.querySelector('[data-round-id="u2"]');
    const user = container.querySelector('[data-turn-id="u2"]');

    expect(round?.contains(divider)).toBe(true);
    expect(user).not.toBeNull();
    expect(divider.compareDocumentPosition(user!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 导航切换行跳转落定后按这个标记在轮次里找分割线闪现（useRoundFlash）。
    expect(round?.querySelector(`[${MODEL_SWITCH_DIVIDER_ATTR}]`)).toBe(divider);
  });
});
