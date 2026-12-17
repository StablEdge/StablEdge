// @vitest-environment jsdom
/**
 * 输入框按键（rawText 在 ChatThreadView 顶层）不应重渲染消息列表：ChatMessageList memo 后，
 * 父组件只有输入状态变化、传给列表的 props 引用都不变时，整个列表跳过渲染。
 */
import { useState, type ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../entities/chat/types";

const renders = vi.hoisted(() => ({ list: 0, bubbles: [] as string[] }));

vi.mock("./ForkOriginDivider", () => ({
  // ChatMessageList 每渲染一次恰好调用一次，用来数列表本身的渲染次数。
  useThreadForkOrigin: () => {
    renders.list += 1;
    return null;
  },
  ForkOriginDivider: () => null,
}));

vi.mock("./MessageBubble", async () => {
  const { memo } = await import("react");
  return {
    MessageBubble: memo(function MessageBubble({ turn }: { turn: RenderTurn }) {
      renders.bubbles.push(turn.turnId);
      return <div>{turn.finalText ?? turn.userText}</div>;
    }),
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
    parts: [{ type: "output", content: `回答 ${n}`, seqNo: n * 2, segmentId: `s${n}` }],
    toolCalls: [],
  };
}

const noop = () => {};
const nullRef = { current: null };
const TURNS: RenderTurn[] = [userTurn(1), assistantTurn(1), userTurn(2), assistantTurn(2)];
const TYPED = ["写", "写个", "写个测试", "写个测试用例"];

// 与 ChatThreadView 一样：列表 props 都是稳定引用（useMemo / useCallback / ref），只有输入框状态在变。
const LIST_PROPS = {
  compact: false,
  turns: TURNS,
  isStreaming: false,
  currentStreamingTurnId: null,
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
} satisfies ComponentProps<typeof ChatMessageList>;

function ThreadViewHarness({ turns }: { turns: RenderTurn[] }) {
  const [rawText, setRawText] = useState("");
  return (
    <div>
      <textarea
        aria-label="composer"
        value={rawText}
        onChange={(event) => setRawText(event.target.value)}
      />
      <ChatMessageList {...LIST_PROPS} turns={turns} />
    </div>
  );
}

function typeInComposer(): HTMLTextAreaElement {
  const composer = screen.getByLabelText<HTMLTextAreaElement>("composer");
  for (const text of TYPED) fireEvent.change(composer, { target: { value: text } });
  return composer;
}

beforeEach(() => {
  renders.list = 0;
  renders.bubbles.length = 0;
});

describe("ChatMessageList memo", () => {
  it("输入框按键（父组件 rawText 变化）不重渲染消息列表与气泡", () => {
    render(<ThreadViewHarness turns={TURNS} />);
    expect(renders.list).toBeGreaterThan(0);
    const listRendersBefore = renders.list;
    renders.bubbles.length = 0;

    const composer = typeInComposer();

    expect(composer.value).toBe(TYPED[TYPED.length - 1]);
    expect(renders.list).toBe(listRendersBefore);
    expect(renders.bubbles).toEqual([]);
  });

  it("列表 props 真的变化时照常渲染", () => {
    const { rerender } = render(<ThreadViewHarness turns={TURNS} />);
    const listRendersBefore = renders.list;

    rerender(<ThreadViewHarness turns={[...TURNS, userTurn(3), assistantTurn(3)]} />);

    expect(renders.list).toBeGreaterThan(listRendersBefore);
    expect(screen.getByText("回答 3")).toBeInTheDocument();
  });
});
