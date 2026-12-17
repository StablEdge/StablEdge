// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import type { RenderTurn } from "../../entities/chat/types";

const withdrawTurn = vi.hoisted(() => vi.fn(async () => ""));
// 模拟"列表按页渲染、完整历史尚未载入"：载入前查不到后续回答。
const history = vi.hoisted(() => ({ loaded: false, answeredAfterLoad: true }));

vi.mock("../../stores/chatStore", async (importOriginal) => {
  const snapshot = () => ({
    modeByThread: {},
    threads: [],
    activeThreadId: "t1",
    hasVisibleAiOutput: () => history.loaded && history.answeredAfterLoad,
    ensureThreadHydrated: async () => {
      history.loaded = true;
    },
    withdrawTurn,
    branchAndResend: vi.fn(),
    stopStreaming: vi.fn(),
    setThreadMode: vi.fn(),
    submitToolApproval: vi.fn(),
    submitQuestionAnswer: vi.fn(),
    statusText: "",
    statusTextByThread: {} as Record<string, string>,
    contextUsageByThread: {},
    streamingByThread: {},
    // 与真实 store 的初始结构一致：用量环据此判断对话是否可压缩。
    segmentsByThread: {},
    hydratedRevisionByThread: {},
    renderPagesByThread: {},
  });
  // 气泡编辑在点击时用 getState 读用户片段（不订阅，避免流式帧触发重渲染）。
  const useChatStore = (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = snapshot();
    return selector ? selector(state) : state;
  };
  useChatStore.getState = snapshot;
  return {
    ...(await importOriginal<typeof import("../../stores/chatStore")>()),
    useChatStore,
  };
});

vi.mock("../../stores/uiPreferencesStore", () => {
  const state = { values: {} as Record<string, string>, loaded: false };
  const useUiPreferences = (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector(state) : state;
  useUiPreferences.subscribe = () => () => {};
  useUiPreferences.getState = () => state;
  return { useUiPreferences };
});

vi.mock("../editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));

vi.mock("../../stores/editorStore", () => ({
  useEditorStore: Object.assign(() => undefined, {
    getState: () => ({}),
  }),
}));

import { ChatMessageList } from "./ChatMessageList";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeAll(async () => {
  await initI18n("zh-CN");
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  withdrawTurn.mockClear();
  history.loaded = false;
  history.answeredAfterLoad = true;
});

const noop = () => {};
const nullRef = { current: null };

const turns: RenderTurn[] = [
  {
    turnId: "u1",
    role: "user",
    createdAt: 10,
    endedAt: 10,
    userText: "刚发出的问题",
    parts: [],
    toolCalls: [],
  },
  {
    turnId: "a1",
    role: "assistant",
    createdAt: 11,
    endedAt: 11,
    parts: [],
    toolCalls: [],
  },
];

function renderList(streaming: boolean) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <ChatMessageList
        compact={false}
        turns={turns}
        isStreaming={streaming}
        currentStreamingTurnId={streaming ? "a1" : null}
        threadId="t1"
        hasMoreHistory={false}
        onLoadMoreHistory={noop}
        scrollContainerRef={nullRef}
        contentWrapRef={nullRef}
        messagesEndRef={nullRef}
        showScrollBtn={false}
        resumeAutoScroll={noop}
        onFillInput={noop}
        onQuoteMessage={noop}
        onExecutePlan={noop}
        onRevisePlan={noop}
      />,
    ),
  );
  const bubble = host.querySelector<HTMLElement>('[data-turn-id="u1"]')!;
  const text = [...bubble.querySelectorAll<HTMLElement>("*")].find(
    (el) => el.children.length === 0 && el.textContent === "刚发出的问题",
  );
  expect(text).toBeTruthy();
  return { bubble, text: text! };
}

describe("点击用户气泡", () => {
  it("对话运行中：还没有 AI 输出的当前问题撤回并取消本轮，不进编辑态", async () => {
    history.answeredAfterLoad = false;
    const { bubble, text } = renderList(true);
    await act(async () => text.click());

    expect(withdrawTurn).toHaveBeenCalledWith("u1", "t1");
    expect(bubble.querySelector("[contenteditable]")).toBeNull();
  });

  it("对话运行中：已有可见回答的问题照旧进入编辑态，不撤回", async () => {
    const { bubble, text } = renderList(true);
    await act(async () => text.click());

    expect(withdrawTurn).not.toHaveBeenCalled();
    expect(bubble.querySelector("[contenteditable]")).not.toBeNull();
  });

  it("完整历史尚未载入：先载入再判断，有回答的问题进入编辑态而不是被撤回", async () => {
    const { bubble, text } = renderList(false);
    await act(async () => text.click());

    expect(history.loaded).toBe(true);
    expect(withdrawTurn).not.toHaveBeenCalled();
    expect(bubble.querySelector("[contenteditable]")).not.toBeNull();
  });
});
