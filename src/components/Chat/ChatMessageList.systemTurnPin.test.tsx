/**
 * 布局：系统轮（来信 / 后台送达 / 定时等）和用户问题一样吸顶，但原位提示条不动——它前面插一个
 * 不占位的 sticky 精简条（SystemTurnPin），原位包装不 sticky；普通用户问题照旧整块吸顶。
 * 已加载窗口首轮从中间开始（起点在更早的页里）时，顶上是吸顶的占位条。
 */
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../stores/chatStore";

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
vi.mock("./MessageBubble", () => ({
  MessageBubble: ({ turn }: { turn: RenderTurn }) => <div>{turn.userText ?? turn.finalText}</div>,
}));
vi.mock("./ChatMarkdown", () => ({
  ChatMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("./chatCards", () => ({ PlanCard: () => null }));
vi.mock("./ForkOriginDivider", () => ({
  ForkOriginDivider: () => null,
  useThreadForkOrigin: () => null,
}));

import { ChatMessageList } from "./ChatMessageList";

const turn = (turnId: string, over: Partial<RenderTurn>): RenderTurn => ({
  turnId,
  role: "user",
  createdAt: 1,
  endedAt: 1,
  parts: [],
  toolCalls: [],
  ...over,
});

function renderList(turns: RenderTurn[], hasMoreHistory = false) {
  return render(
    <ChatMessageList
      compact={false}
      turns={turns}
      isStreaming={false}
      currentStreamingTurnId={null}
      threadId="thread-1"
      hasMoreHistory={hasMoreHistory}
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

const leadWrapper = (container: HTMLElement, turnId: string) =>
  container.querySelector(`[data-turn-id="${turnId}"]`)?.parentElement ?? null;
const roundOf = (container: HTMLElement, roundId: string) =>
  container.querySelector<HTMLElement>(`[data-round-id="${roundId}"]`)!;

describe("ChatMessageList 系统轮吸顶", () => {
  it("系统轮原位包装不 sticky，前面多一个 sticky 精简条；普通问题仍整块吸顶", () => {
    const { container } = renderList([
      turn("u1", { userText: "普通问题" }),
      turn("a1", { role: "assistant", finalText: "回答一" }),
      turn("u2", { userText: "来信", systemOrigin: "peer_message" }),
      turn("a2", { role: "assistant", finalText: "回答二" }),
      turn("u3", { userText: "" }),
      turn("a3", { role: "assistant", finalText: "回答三" }),
    ]);
    expect(leadWrapper(container, "u1")?.className).toContain("sticky");
    expect(roundOf(container, "u1").querySelector('[data-testid="system-turn-pin"]')).toBeNull();
    for (const id of ["u2", "u3"]) {
      const wrapper = leadWrapper(container, id);
      expect(wrapper?.className).not.toContain("sticky");
      expect(wrapper?.hasAttribute("data-chat-pinned-lead")).toBe(false);
      const pin = roundOf(container, id).querySelector<HTMLElement>(
        '[data-testid="system-turn-pin"]',
      );
      expect(pin?.className.split(/\s+/)).toEqual(expect.arrayContaining(["sticky", "z-10"]));
      // 精简条排在原位提示条之前，且还没滚过吸顶线：隐藏、不可交互，也不算吸顶件。
      expect(pin?.nextElementSibling).toBe(wrapper);
      const layer = pin?.querySelector('[data-testid="system-turn-pin-layer"]');
      expect(layer?.getAttribute("aria-hidden")).toBe("true");
      expect(layer?.hasAttribute("data-chat-pinned-lead")).toBe(false);
    }
  });

  it("滚动容器带吸顶件据以测量的标记", () => {
    const { container } = renderList([turn("u1", { userText: "普通问题" })]);
    expect(container.querySelector("[data-chat-scroll-root]")).not.toBeNull();
  });

  it("首轮以助手轮开头且更早还有记录时，顶上是吸顶的占位条，助手轮本身不吸顶", () => {
    const { container } = renderList(
      [
        turn("a0", { role: "assistant", finalText: "续跑" }),
        turn("u1", { userText: "普通问题" }),
        turn("a1", { role: "assistant", finalText: "回答" }),
      ],
      true,
    );
    const placeholder = container.querySelector<HTMLElement>(
      '[data-testid="round-start-placeholder"]',
    );
    expect(placeholder).not.toBeNull();
    const holder = placeholder?.parentElement;
    expect(holder?.className).toContain("sticky");
    expect(holder?.hasAttribute("data-chat-pinned-lead")).toBe(true);
    expect(leadWrapper(container, "a0")?.className).not.toContain("sticky");
    expect(container.querySelectorAll('[data-testid="round-start-placeholder"]')).toHaveLength(1);
  });

  it("没有更早记录时以助手轮开头的首轮不画占位条", () => {
    const { container } = renderList([
      turn("a0", { role: "assistant", finalText: "续跑" }),
      turn("u1", { userText: "普通问题" }),
    ]);
    expect(container.querySelector('[data-testid="round-start-placeholder"]')).toBeNull();
    expect(leadWrapper(container, "a0")?.className).not.toContain("sticky");
  });
});
