// @vitest-environment jsdom
/**
 * 流式合帧只替换最新一轮的 turn：历史轮的气泡不应随之重渲（性能方案 G1）。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../entities/chat/types";

const bubbleRenders: string[] = [];

vi.mock("./MessageBubble", async () => {
  const { memo } = await import("react");
  return {
    MessageBubble: memo(function MessageBubble({ turn }: { turn: RenderTurn }) {
      bubbleRenders.push(turn.turnId);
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

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  bubbleRenders.length = 0;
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

function assistantTurn(n: number, text: string): RenderTurn {
  return {
    turnId: `a${n}`,
    role: "assistant",
    createdAt: n * 10 + 1,
    endedAt: n * 10 + 2,
    finalText: text,
    parts: [{ type: "output", content: text, seqNo: n * 2, segmentId: `s${n}` }],
    toolCalls: [],
  };
}

const noop = () => {};
const nullRef = { current: null };

function list(turns: RenderTurn[]) {
  return (
    <ChatMessageList
      compact={false}
      turns={turns}
      isStreaming
      currentStreamingTurnId="a20"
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
    />
  );
}

describe("ChatMessageList 流式合帧", () => {
  it("只重渲最新一轮，历史轮气泡渲染次数为 0", () => {
    const history: RenderTurn[] = [];
    for (let i = 1; i < 20; i += 1) history.push(userTurn(i), assistantTurn(i, `回答 ${i}`));
    const latestUser = userTurn(20);

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(list([...history, latestUser, assistantTurn(20, "流")])));
    expect(bubbleRenders).toHaveLength(40);
    bubbleRenders.length = 0;

    let text = "流";
    for (let frame = 0; frame < 5; frame += 1) {
      text += "式";
      act(() => root!.render(list([...history, latestUser, assistantTurn(20, text)])));
    }

    expect(new Set(bubbleRenders)).toEqual(new Set(["a20"]));
    expect(host.textContent).toContain(text);
  });
});
