/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setIslandLayout = vi.fn().mockResolvedValue(undefined);
const expandIsland = vi.fn().mockResolvedValue(undefined);
vi.mock("./islandController", () => ({
  setIslandLayout: (layout: string) => setIslandLayout(layout),
  expandIsland: () => expandIsland(),
}));

import type { ChatSegment } from "../../entities/chat/segmentTypes";
import { useChatStore } from "../../stores/chatStore";
import {
  findPendingAction,
  ISLAND_HINT_TIMEOUT_MS,
  latestReplyText,
  summarizeHintText,
  useIslandHintBar,
} from "./islandHint";
import { useIslandStore } from "./islandStore";

const THREAD = "t-island";

function segment(patch: Partial<ChatSegment> & { id: string }): ChatSegment {
  return {
    threadId: THREAD,
    turnId: "turn-1",
    seqNo: 1,
    createdAt: 0,
    role: "assistant",
    segType: "assistant_final",
    content: "",
    ...patch,
  };
}

function setChat(patch: Record<string, unknown>) {
  act(() => {
    useChatStore.setState(patch as never);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  setIslandLayout.mockClear();
  expandIsland.mockClear();
  useIslandStore.setState({ form: "island", layout: "orb", pinned: false, transitioning: false });
  useChatStore.setState({
    threads: [{ id: THREAD, title: "岛对话" }] as never,
    segmentsByThread: { [THREAD]: [] },
    streamingByThread: {},
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("summarizeHintText", () => {
  it("collapses whitespace and truncates with an ellipsis", () => {
    expect(summarizeHintText("  a\n b\tc  ")).toBe("a b c");
    expect(summarizeHintText("x".repeat(60), 10)).toBe(`${"x".repeat(10)}…`);
  });
});

describe("latestReplyText", () => {
  it("takes the last non-empty assistant final", () => {
    expect(
      latestReplyText([
        segment({ id: "a", content: "旧回复" }),
        segment({ id: "b", segType: "tool_call", content: "tool" }),
        segment({ id: "c", content: "最新一条" }),
        segment({ id: "d", content: "   " }),
      ]),
    ).toBe("最新一条");
  });

  it("is empty when nothing was answered yet", () => {
    expect(latestReplyText([])).toBe("");
  });
});

describe("findPendingAction", () => {
  it("reports a pending permission with the tool name", () => {
    const hint = findPendingAction([
      segment({
        id: "p1",
        segType: "tool_permission",
        metadata: { status: "pending", toolName: "write_file" },
      }),
    ]);
    expect(hint).toMatchObject({ kind: "attention", text: "write_file", key: "permission:p1" });
  });

  it("ignores approved permissions and answered questions", () => {
    expect(
      findPendingAction([
        segment({ id: "p1", segType: "tool_permission", metadata: { status: "approved" } }),
        segment({ id: "q1", segType: "ask_question", metadata: { answer: "B" } }),
        segment({ id: "q2", segType: "ask_question", metadata: { answerExpired: true } }),
      ]),
    ).toBeNull();
  });

  it("reports an unanswered question with its text", () => {
    const hint = findPendingAction([
      segment({ id: "q1", segType: "ask_question", metadata: { question: "选哪一个？" } }),
    ]);
    expect(hint).toMatchObject({ kind: "attention", text: "选哪一个？", key: "question:q1" });
  });
});

describe("useIslandHintBar", () => {
  it("shows a reply hint and asks the host for the hint layout", () => {
    setChat({ streamingByThread: { [THREAD]: true } });
    const { result } = renderHook(() => useIslandHintBar("orb", THREAD));
    expect(result.current).toBeNull();

    setChat({
      streamingByThread: {},
      segmentsByThread: { [THREAD]: [segment({ id: "a", content: "做好了，三个文件都改完了" })] },
    });

    expect(result.current).toMatchObject({ kind: "reply", text: "做好了，三个文件都改完了" });
    expect(setIslandLayout).toHaveBeenCalledWith("hint");
  });

  it("hides the hint after the timeout", () => {
    const { result } = renderHook(() => useIslandHintBar("orb", THREAD));
    setChat({
      segmentsByThread: {
        [THREAD]: [
          segment({ id: "q", segType: "ask_question", metadata: { question: "用哪个？" } }),
        ],
      },
    });
    expect(result.current).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(ISLAND_HINT_TIMEOUT_MS + 1);
    });
    expect(result.current).toBeNull();
  });

  it("does not pass off the previous round's reply when this round ended without one", () => {
    useChatStore.setState({
      segmentsByThread: { [THREAD]: [segment({ id: "old", content: "上一轮的回复" })] },
      streamingByThread: { [THREAD]: true },
    } as never);
    const { result } = renderHook(() => useIslandHintBar("orb", THREAD));
    // 本轮被中止：只有用户消息，没有 final。
    setChat({
      streamingByThread: {},
      segmentsByThread: {
        [THREAD]: [
          segment({ id: "old", content: "上一轮的回复" }),
          segment({
            id: "u2",
            turnId: "turn-2",
            role: "user",
            segType: "user",
            content: "再来",
          }),
        ],
      },
    });
    expect(result.current).toBeNull();
    expect(latestReplyText([segment({ id: "x", content: "同轮" })], "turn-1")).toBe("同轮");
    expect(latestReplyText([segment({ id: "x", content: "别轮" })], "turn-2")).toBe("");
  });

  it("does not treat history from before the island opened as a new event", () => {
    useChatStore.setState({
      segmentsByThread: {
        [THREAD]: [segment({ id: "q", segType: "ask_question", metadata: { question: "老问题" } })],
      },
    } as never);
    const { result } = renderHook(() => useIslandHintBar("orb", THREAD));
    expect(result.current).toBeNull();
  });

  it("drops the hint once the capsule is open", () => {
    const { result, rerender } = renderHook(
      ({ layout }: { layout: "orb" | "capsule" }) => useIslandHintBar(layout, THREAD),
      { initialProps: { layout: "orb" as "orb" | "capsule" } },
    );
    setChat({
      segmentsByThread: {
        [THREAD]: [segment({ id: "q", segType: "ask_question", metadata: { question: "选哪个" } })],
      },
    });
    expect(result.current).not.toBeNull();
    rerender({ layout: "capsule" });
    expect(result.current).toBeNull();
  });
});
