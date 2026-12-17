// @vitest-environment jsdom
/**
 * 复现探针：发送一条新消息时，上一轮的子树是否被 React 卸载重建。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import type { RenderTurn } from "../../entities/chat/types";

vi.mock("../../stores/chatStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatStore")>()),
  useChatStore: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      modeByThread: {},
      threads: [],
      streamingByThread: {},
      activeThreadId: "t1",
      hasVisibleAiOutput: () => true,
      ensureThreadHydrated: vi.fn(async () => undefined),
      withdrawTurn: vi.fn(),
      branchAndResend: vi.fn(),
      stopStreaming: vi.fn(),
      isStreaming: false,
      setThreadMode: vi.fn(),
      submitToolApproval: vi.fn(),
      submitQuestionAnswer: vi.fn(),
      statusText: "",
      statusTextByThread: {} as Record<string, string>,
    };
    return selector ? selector(state) : state;
  },
}));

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
});

function userTurn(n: number): RenderTurn {
  return {
    turnId: `u${n}`,
    role: "user",
    createdAt: n * 10,
    endedAt: n * 10,
    userText: `问题 ${n}`,
    parts: [],
    toolCalls: [],
  };
}

function assistantTurn(n: number): RenderTurn {
  return {
    turnId: `a${n}`,
    role: "assistant",
    createdAt: n * 10 + 1,
    endedAt: n * 10 + 2,
    finalText: `回答 ${n}`,
    parts: [{ type: "output", content: `回答 ${n} 的正文`, seqNo: n * 2, segmentId: `s${n}` }],
    toolCalls: [],
  };
}

function thread(rounds: number): RenderTurn[] {
  const turns: RenderTurn[] = [];
  for (let i = 1; i <= rounds; i += 1) turns.push(userTurn(i), assistantTurn(i));
  return turns;
}

const noop = () => {};
const nullRef = { current: null };

function renderList(turns: RenderTurn[], streamingTurnId: string | null) {
  const props = {
    compact: false,
    turns,
    isStreaming: streamingTurnId !== null,
    currentStreamingTurnId: streamingTurnId,
    threadId: "t1",
    hasMoreHistory: false,
    onLoadMoreHistory: noop,
    scrollContainerRef: nullRef,
    contentWrapRef: nullRef,
    messagesEndRef: nullRef,
    showScrollBtn: false,
    resumeAutoScroll: noop,
    onFillInput: noop,
    onQuoteMessage: noop,
    onExecutePlan: noop,
    onRevisePlan: noop,
  };
  return <ChatMessageList {...props} />;
}

function nodeFor(preview: string): HTMLElement {
  const n = preview.replace(/^(问题|回答)\s+/, "");
  const id = preview.startsWith("问题") ? `u${n}` : `a${n}`;
  const el = host!.querySelector<HTMLElement>(`[data-turn-id="${id}"]`);
  if (!el) throw new Error(`找不到 ${preview}`);
  return el;
}

/** 模拟按下发送：追加一个 user turn 与一个空的流式 assistant turn。 */
function send(before: RenderTurn[], n: number): RenderTurn[] {
  return [
    ...before,
    userTurn(n),
    {
      turnId: `a${n}`,
      role: "assistant" as const,
      createdAt: n * 10 + 1,
      endedAt: n * 10 + 1,
      parts: [],
      toolCalls: [],
    },
  ];
}

function snapshotNodes(previews: string[]): Map<string, HTMLElement> {
  return new Map(previews.map((p) => [p, nodeFor(p)]));
}

function remountedAmong(snapshot: Map<string, HTMLElement>): string[] {
  return [...snapshot.entries()]
    .filter(([, node]) => !host!.contains(node))
    .map(([preview]) => preview);
}

function mount(turns: RenderTurn[]) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(renderList(turns, null)));
}

describe("ChatMessageList 发送时的子树稳定性", () => {
  it("发送新消息不会卸载仍在完整渲染的历史轮次", () => {
    const before = thread(2);
    mount(before);
    const snapshot = snapshotNodes(["问题 1", "回答 1", "问题 2", "回答 2"]);

    act(() => root!.render(renderList(send(before, 3), "a3")));

    expect(remountedAmong(snapshot)).toEqual([]);
  });

  it("上一轮从 sticky 容器移入历史列表时复用所有已加载轮次", () => {
    const before = thread(3);
    mount(before);
    const snapshot = snapshotNodes(["问题 1", "回答 1", "问题 2", "回答 2", "问题 3", "回答 3"]);

    act(() => root!.render(renderList(send(before, 4), "a4")));

    expect(remountedAmong(snapshot)).toEqual([]);
    expect(host!.contains(snapshot.get("回答 3")!)).toBe(true);
  });

  it("历史轮次的问题气泡同样悬浮在本轮顶部", () => {
    mount(thread(3));

    for (const preview of ["问题 1", "问题 2", "问题 3"]) {
      expect(nodeFor(preview).parentElement).toHaveClass("sticky");
    }
  });
});

describe("ChatMessageList 输入框上方已显示的 todos", () => {
  it("正文里不再重复渲染进度条里那张清单，其它清单照常显示", () => {
    const turns = thread(2);
    const last = turns[turns.length - 1];
    const todoPart = {
      type: "todo_list" as const,
      seqNo: 99,
      todos: [
        { id: "t0", content: "步骤 0", activeForm: "正在做步骤 0", status: "pending" as const },
      ],
    };
    const withTodo = [...turns.slice(0, -1), { ...last, parts: [...last.parts, todoPart] }];

    mount(withTodo);
    expect(nodeFor("回答 2").textContent).toContain("步骤 0");

    act(() =>
      root!.render(
        <ChatMessageList
          {...renderList(withTodo, null).props}
          dockedTodo={{ part: todoPart, turnId: "a2" }}
        />,
      ),
    );
    expect(nodeFor("回答 2").textContent).not.toContain("步骤 0");
    expect(nodeFor("回答 2").textContent).toContain("回答 2 的正文");
  });
});
