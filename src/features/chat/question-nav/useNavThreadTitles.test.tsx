// @vitest-environment jsdom
/**
 * 来信方标题由导航层统一订阅（useNavThreadTitles）：别的对话流式 token 引起的 chatStore
 * 更新（对话标题不变）不重渲导航与任何行；某个标题变了只重渲引用它的来信行。
 * 用真实的 chatStore 与真实的 hook。
 */
import { act, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../entities/chat/coreTypes";
import { useChatStore } from "../../../stores/chatStore";
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import { ITEM_TEST_ID, plainQ, renderNav, translate } from "./__fixtures__/questionNavHarness";
import { referencedThreadIds, useNavThreadTitles } from "./useNavThreadTitles";

const h = vi.hoisted(() => ({ translations: 0, peerRows: 0 }));
const PEER_ROW_PROBE_KEY = "questionNav.peerChip";

// 导航本身与来源行每次渲染都调 useTranslation；来信行每次渲染恰调一次 peerChip。
vi.mock("react-i18next", () => ({
  useTranslation: () => {
    h.translations += 1;
    return {
      t: (key: string, vars?: Record<string, string | number>) => {
        if (key === PEER_ROW_PROBE_KEY) h.peerRows += 1;
        return translate(key, vars);
      },
    };
  },
}));
vi.mock("../../peer-inbox/peerMessages", () => ({ openPeerThread: vi.fn() }));
vi.mock("../../../stores/subAgentTabActions", () => ({ openSubAgentTab: vi.fn() }));
vi.mock("../../../components/Chat/messageText", () => ({ copyText: vi.fn() }));

const OTHER_THREAD = "t-other";
const TOKEN_UPDATES = 5;
const initialState = useChatStore.getState();

const thread = (id: string, title: string, updatedAt = 1): Thread => ({
  id,
  title,
  createdAt: 1,
  updatedAt,
});

const letter = (idx: number, from: string): UserQuestionAnchor => ({
  turnId: `t${idx}`,
  content: `来信 ${idx}`,
  source: "peer",
  peerFromThreadId: from,
});

/** 来信之间夹普通问题，不合组：每封来信各占一行。 */
const QUESTIONS: UserQuestionAnchor[] = [
  letter(0, "t-a"),
  plainQ(1),
  letter(2, "t-b"),
  plainQ(3),
  letter(4, "t-a"),
];

function setThreads(threads: Thread[]) {
  act(() => useChatStore.setState({ threads }));
}

/** 模拟别的对话在流式输出：每个 token 换新 segmentsByThread，顺带刷新 updatedAt（标题不变）。 */
function streamOtherThreadTokens() {
  for (let i = 0; i < TOKEN_UPDATES; i += 1) {
    act(() =>
      useChatStore.setState((state) => ({
        segmentsByThread: { ...state.segmentsByThread, [OTHER_THREAD]: [] },
        threads: state.threads.map((item) =>
          item.id === OTHER_THREAD ? { ...item, updatedAt: item.updatedAt + 1 } : item,
        ),
      })),
    );
  }
}

function chips(): string[] {
  return screen
    .getAllByTestId(ITEM_TEST_ID)
    .filter((el) => el.hasAttribute("data-source"))
    .map((el) => el.querySelector("[data-testid='question-nav-chip']")?.textContent ?? "");
}

function resetCounts() {
  h.translations = 0;
  h.peerRows = 0;
}

beforeEach(() => {
  resetCounts();
  setThreads([thread("t-a", "A 会话"), thread("t-b", "B 会话"), thread(OTHER_THREAD, "别的")]);
});

afterEach(() => {
  act(() => useChatStore.setState(initialState, true));
});

describe("referencedThreadIds", () => {
  it("按出现顺序去重，没有来信时返回同一个空数组", () => {
    expect(referencedThreadIds(QUESTIONS)).toEqual(["t-a", "t-b"]);
    const empty = referencedThreadIds([plainQ(0)]);
    expect(empty).toEqual([]);
    expect(referencedThreadIds([plainQ(1)])).toBe(empty);
  });
});

describe("useNavThreadTitles", () => {
  it("标题不变时返回同一个 Map；标题变了或对话被删才换新", () => {
    const ids = ["t-a", "t-b", "t-gone"];
    const { result } = renderHook(() => useNavThreadTitles(ids));
    const first = result.current;
    expect([...first]).toEqual([
      ["t-a", "A 会话"],
      ["t-b", "B 会话"],
    ]);
    streamOtherThreadTokens();
    expect(result.current).toBe(first);
    setThreads(useChatStore.getState().threads.map((item) => ({ ...item })));
    expect(result.current).toBe(first);
    setThreads([thread("t-a", "A 改名"), thread("t-b", "B 会话")]);
    expect(result.current.get("t-a")).toBe("A 改名");
    const renamed = result.current;
    setThreads([thread("t-a", "A 改名")]);
    expect(result.current).not.toBe(renamed);
    expect(result.current.has("t-b")).toBe(false);
  });
});

describe("ChatQuestionNav 来信标题统一订阅", () => {
  it("别的对话 token 引起 chatStore 更新（标题不变）时导航与各行都不重渲", () => {
    renderNav(QUESTIONS, 1);
    expect(h.peerRows).toBe(3);
    expect(chips()).toEqual(["↘ 来信 · A 会话", "↘ 来信 · B 会话", "↘ 来信 · A 会话"]);
    resetCounts();
    streamOtherThreadTokens();
    setThreads(useChatStore.getState().threads.map((item) => ({ ...item })));
    expect(h).toEqual({ translations: 0, peerRows: 0 });
  });

  it("某个来信方改名只重渲引用它的那一行（外加导航本身一次）", () => {
    renderNav(QUESTIONS, 1);
    resetCounts();
    setThreads([thread("t-a", "A 会话"), thread("t-b", "B 新名"), thread(OTHER_THREAD, "别的")]);
    expect(h).toEqual({ translations: 2, peerRows: 1 });
    expect(chips()).toEqual(["↘ 来信 · A 会话", "↘ 来信 · B 新名", "↘ 来信 · A 会话"]);
  });

  it("来信方对话被删：引用它的行退回快照 / 未命名，其余行不动", () => {
    renderNav(QUESTIONS, 1);
    resetCounts();
    setThreads([thread("t-b", "B 会话"), thread(OTHER_THREAD, "别的")]);
    expect(h.peerRows).toBe(2);
    expect(chips()).toEqual(["↘ 来信 · 未命名对话", "↘ 来信 · B 会话", "↘ 来信 · 未命名对话"]);
  });
});
