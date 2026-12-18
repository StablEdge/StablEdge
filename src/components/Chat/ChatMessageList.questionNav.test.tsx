// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../stores/chatStore";

const questionNavState = vi.hoisted(() => ({
  questions: [
    { turnId: "u1", content: "早退呢" },
    { turnId: "u2", content: "整个公司大量反馈沟通能力不足，而且有大量群聊" },
  ] as Array<{ turnId: string; content: string; modelKey?: string }>,
  visible: true,
  activeIdx: 1,
  navRef: { current: null as HTMLDivElement | null },
  scrollToQuestion: vi.fn(),
  jumping: false,
}));

vi.mock("./useQuestionNav", () => ({
  useQuestionNav: () => questionNavState,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "message.questionNav": "问题提纲",
        "message.emptyContent": "(空)",
        "message.scrollToBottom": "回到底部",
        "message.loadEarlier": "加载更早消息",
      })[key] ?? key,
  }),
}));
vi.mock("../../stores/uiPreferencesStore", () => ({
  useUiPreferences: Object.assign(
    (selector: (state: { values: Record<string, string> }) => unknown) => selector({ values: {} }),
    { subscribe: () => () => {}, getState: () => ({ values: {} }) },
  ),
}));
vi.mock("./ChatEmptyState", () => ({ ChatEmptyState: () => <div>empty</div> }));
vi.mock("./MessageBubble", () => ({
  MessageBubble: ({ turn }: { turn: RenderTurn }) => <div>{turn.userText ?? turn.finalText}</div>,
}));
vi.mock("./chatCards", () => ({ PlanCard: () => null }));

import { ChatMessageList } from "./ChatMessageList";

const turns: RenderTurn[] = [
  {
    turnId: "u1",
    role: "user",
    createdAt: 1,
    endedAt: 1,
    userText: "早退呢",
    parts: [],
    toolCalls: [],
  },
  {
    turnId: "a1",
    role: "assistant",
    createdAt: 2,
    endedAt: 2,
    finalText: "助手回答不应出现在提纲里",
    parts: [],
    toolCalls: [],
  },
  {
    turnId: "u2",
    role: "user",
    createdAt: 3,
    endedAt: 3,
    userText: "整个公司大量反馈沟通能力不足，而且有大量群聊",
    parts: [],
    toolCalls: [],
  },
];

afterEach(() => {
  questionNavState.scrollToQuestion.mockReset();
  questionNavState.visible = true;
  document.body.replaceChildren();
});

interface ListOptions {
  scrollContainerRef?: { current: HTMLDivElement | null };
  hasMoreHistory?: boolean;
  onLoadMoreHistory?: () => void;
}

function listElement({
  scrollContainerRef = { current: null },
  hasMoreHistory = false,
  onLoadMoreHistory = vi.fn(),
}: ListOptions = {}) {
  return (
    <ChatMessageList
      compact={false}
      turns={turns}
      isStreaming={false}
      currentStreamingTurnId={null}
      threadId="thread-1"
      hasMoreHistory={hasMoreHistory}
      onLoadMoreHistory={onLoadMoreHistory}
      scrollContainerRef={scrollContainerRef}
      contentWrapRef={{ current: null }}
      messagesEndRef={{ current: null }}
      showScrollBtn={false}
      resumeAutoScroll={vi.fn()}
      onFillInput={vi.fn()}
      onQuoteMessage={vi.fn()}
      onExecutePlan={vi.fn()}
      onRevisePlan={vi.fn()}
    />
  );
}

function renderList(scrollContainerRef: { current: HTMLDivElement | null } = { current: null }) {
  return render(listElement({ scrollContainerRef }));
}

describe("ChatMessageList 用户问题提纲", () => {
  it("只渲染用户问题，不含助手回答；当前条带 is-active", () => {
    renderList();
    const items = screen.getAllByTestId("question-nav-item");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("早退呢");
    expect(items[1]).toHaveTextContent("整个公司大量反馈沟通能力不足，而且有大量群聊");
    expect(items[1]).toHaveClass("is-active");
    expect(
      screen.queryByText("助手回答不应出现在提纲里", { selector: ".sd-questionNav *" }),
    ).toBeNull();
    expect(document.querySelector(".sd-anchorBar")).toBeNull();
  });

  it("点击条目跳到对应问题；悬停显示完整预览", () => {
    renderList();
    const items = screen.getAllByTestId("question-nav-item");
    fireEvent.click(items[0]);
    expect(questionNavState.scrollToQuestion).toHaveBeenCalledWith(0);

    fireEvent.mouseEnter(items[1]);
    expect(screen.getByRole("tooltip")).toHaveTextContent(
      "整个公司大量反馈沟通能力不足，而且有大量群聊",
    );
  });

  it("将 wheel 转发到真实滚动容器并限制边界", () => {
    const scrollRef: { current: HTMLDivElement | null } = { current: null };
    renderList(scrollRef);
    const scrollBox = scrollRef.current!;
    Object.defineProperty(scrollBox, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(scrollBox, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(scrollBox, "scrollTop", {
      configurable: true,
      writable: true,
      value: 100,
    });

    const nav = document.querySelector(".sd-questionNav")!;
    const forwarded: number[][] = [];
    scrollBox.addEventListener("wheel", (event) => {
      forwarded.push([scrollBox.scrollTop, event.deltaY, event.deltaMode, Number(event.bubbles)]);
    });
    fireEvent.wheel(nav, { deltaY: -80, ctrlKey: true });
    expect(scrollBox.scrollTop).toBe(100);
    fireEvent.wheel(nav, { deltaY: 80, deltaMode: 0 });
    expect(forwarded).toEqual([[100, 80, 0, 0]]);
    expect(scrollBox.scrollTop).toBe(180);
    fireEvent.wheel(nav, { deltaY: 2000, deltaMode: 0 });
    expect(scrollBox.scrollTop).toBe(800);
    fireEvent.wheel(nav, { deltaY: -2000, deltaMode: 0 });
    expect(scrollBox.scrollTop).toBe(0);
    expect(forwarded.at(-1)).toEqual([800, -2000, 0, 0]);
  });

  it("导航自身可滚时滚到头也不带动对话", () => {
    const scrollRef: { current: HTMLDivElement | null } = { current: null };
    renderList(scrollRef);
    const scrollBox = scrollRef.current!;
    Object.defineProperty(scrollBox, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(scrollBox, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(scrollBox, "scrollTop", {
      configurable: true,
      writable: true,
      value: 100,
    });

    const nav = document.querySelector<HTMLElement>(".sd-questionNav")!;
    Object.defineProperty(nav, "scrollHeight", { configurable: true, value: 600 });
    Object.defineProperty(nav, "clientHeight", { configurable: true, value: 300 });
    Object.defineProperty(nav, "scrollTop", { configurable: true, writable: true, value: 300 });

    const forwarded = vi.fn();
    scrollBox.addEventListener("wheel", forwarded);
    const atBottom = fireEvent.wheel(nav, { deltaY: 120, deltaMode: 0 });
    nav.scrollTop = 0;
    fireEvent.wheel(nav, { deltaY: -120, deltaMode: 0 });

    expect(scrollBox.scrollTop).toBe(100);
    expect(atBottom).toBe(true);
    expect(forwarded).not.toHaveBeenCalled();
  });

  it("模型切换处插入标记，点击定位到分割线", () => {
    const original = questionNavState.questions;
    questionNavState.questions = [
      { turnId: "u1", content: "早退呢", modelKey: "gpt" },
      { turnId: "u2", content: "整个公司大量反馈沟通能力不足，而且有大量群聊", modelKey: "claude" },
    ];
    try {
      renderList();
      const marker = screen.getByTestId("question-nav-model-switch");
      const items = screen.getAllByTestId("question-nav-item");
      expect(items).toHaveLength(2);
      expect(marker.compareDocumentPosition(items[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      expect(items[0].compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );

      fireEvent.click(marker);
      expect(questionNavState.scrollToQuestion).toHaveBeenCalledWith(1, "modelSwitch");

      fireEvent.mouseEnter(marker);
      expect(screen.getByRole("tooltip")).toHaveTextContent("modelSwitch.hint");
    } finally {
      questionNavState.questions = original;
    }
  });

  it("导航跳转进行中不挂历史哨兵（跳转途中不在上方前插历史），结束后恢复", () => {
    const observed: Element[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe = (target: Element) => {
          observed.push(target);
        };
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    questionNavState.jumping = true;
    const scrollContainerRef: { current: HTMLDivElement | null } = { current: null };
    try {
      const view = render(listElement({ scrollContainerRef, hasMoreHistory: true }));
      expect(observed).not.toContain(screen.getByTestId("history-sentinel"));

      questionNavState.jumping = false;
      view.rerender(
        listElement({ scrollContainerRef, hasMoreHistory: true, onLoadMoreHistory: vi.fn() }),
      );
      expect(observed).toContain(screen.getByTestId("history-sentinel"));
    } finally {
      questionNavState.jumping = false;
      vi.unstubAllGlobals();
    }
  });

  it("未溢出时不渲染提纲", () => {
    questionNavState.visible = false;
    renderList();
    expect(screen.queryByTestId("question-nav-item")).not.toBeInTheDocument();
  });
});
