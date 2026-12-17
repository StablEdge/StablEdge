/**
 * 两条相邻的长用户气泡：上一条展开后整轮要抬到下一轮（sticky 头 + 气泡）之上，且不被
 * content-visibility 裁掉；同一时间只展开一条（点下一条的箭头时上一条先收起）。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import resolveConfig from "tailwindcss/resolveConfig";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import tailwindConfig from "../../../tailwind.config";
import { initI18n } from "../../i18n";
import type { RenderTurn } from "../../entities/chat/types";

vi.mock("../../stores/chatStore", async (importOriginal) => {
  const snapshot = () => ({
    modeByThread: {},
    threads: [],
    activeThreadId: "t1",
    hasVisibleAiOutput: () => true,
    ensureThreadHydrated: async () => {},
    withdrawTurn: vi.fn(),
    branchAndResend: vi.fn(),
    stopStreaming: vi.fn(),
    setThreadMode: vi.fn(),
    submitToolApproval: vi.fn(),
    submitQuestionAnswer: vi.fn(),
    statusText: "",
    statusTextByThread: {} as Record<string, string>,
    contextUsageByThread: {},
    streamingByThread: {},
    segmentsByThread: {},
    hydratedRevisionByThread: {},
    renderPagesByThread: {},
  });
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
  useEditorStore: Object.assign(() => undefined, { getState: () => ({}) }),
}));

import { ChatMessageList } from "./ChatMessageList";

const RAISED_ROUND_SELECTOR = "[data-round-id]:has(.sd-bubblePanel)";
const LONG_TEXT = Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 行`).join("\n");
const noop = () => {};
const nullRef = { current: null };

const turn = (turnId: string, role: RenderTurn["role"]): RenderTurn => ({
  turnId,
  role,
  createdAt: 1,
  endedAt: 1,
  userText: role === "user" ? LONG_TEXT : undefined,
  parts: [],
  toolCalls: [],
});

beforeAll(async () => {
  await initI18n("zh-CN");
});

afterEach(() => vi.restoreAllMocks());

function renderTwoLongBubbles() {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(80);
  const view = render(
    <ChatMessageList
      compact={false}
      turns={[turn("u1", "user"), turn("a1", "assistant"), turn("u2", "user")]}
      isStreaming={false}
      currentStreamingTurnId={null}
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
  );
  const round = (id: string) =>
    view.container.querySelector<HTMLElement>(`[data-round-id="${id}"]`)!;
  const toggleOf = (id: string) =>
    round(id).querySelector<HTMLButtonElement>('[data-testid="user-bubble-toggle"]')!;
  return { round, toggleOf };
}

/** 轮次容器是否命中 index.css 的抬升规则（jsdom 29 支持 :has）。 */
function isRaised(element: HTMLElement): boolean {
  return element.matches(RAISED_ROUND_SELECTOR);
}

/** 模拟一次真实点击：先 pointerdown（document 捕获阶段的「点外面收起」），再 click。 */
function press(element: HTMLElement) {
  act(() => {
    fireEvent.pointerDown(element);
    fireEvent.click(element);
  });
}

describe("用户长气泡展开浮层的层级", () => {
  it("index.css 用 :has 把展开中的轮次抬到 sticky 头之上并解除 content-visibility 跳过", () => {
    const css = readFileSync(resolve("src/index.css"), "utf8");
    const rule = css.match(/\[data-round-id\]:has\(\.sd-bubblePanel\)\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/position:\s*relative;/);
    expect(rule).toMatch(/z-index:\s*theme\("zIndex\.20"\);/);
    expect(rule).toMatch(/content-visibility:\s*visible !important;/);
    // 抬升层级必须高于每轮首块的 sticky z-10，后一轮的吸顶头才盖不住前一轮的浮层。
    // 读解析后的完整主题（默认刻度 + extend），20/10 来自 tailwind 默认 zIndex。
    const zIndex = resolveConfig(tailwindConfig).theme.zIndex;
    expect(zIndex["20"]).toBeDefined();
    expect(zIndex["10"]).toBeDefined();
    expect(Number(zIndex["20"])).toBeGreaterThan(Number(zIndex["10"]));
    // 锁定每轮首块吸顶包装确实用的是 z-10。
    const listSource = readFileSync(resolve("src/components/Chat/ChatMessageList.tsx"), "utf8");
    const stickyClass =
      listSource.match(/data-chat-pinned-lead[\s\S]*?["`](sticky [^"`$]*)/)?.[1] ?? "";
    expect(stickyClass.split(/\s+/)).toContain("z-10");
  });

  it("展开上一条时只抬升它所在的轮次，收起后恢复", () => {
    const { round, toggleOf } = renderTwoLongBubbles();
    expect(isRaised(round("u1"))).toBe(false);
    expect(isRaised(round("u2"))).toBe(false);

    press(toggleOf("u1"));
    expect(round("u1").querySelector('[data-testid="user-bubble-panel"]')).not.toBeNull();
    expect(isRaised(round("u1"))).toBe(true);
    expect(isRaised(round("u2"))).toBe(false);

    press(toggleOf("u1"));
    expect(screen.queryByTestId("user-bubble-panel")).toBeNull();
    expect(isRaised(round("u1"))).toBe(false);
  });

  it("同一时间只展开一条：点下一条的箭头时上一条先收起", () => {
    const { round, toggleOf } = renderTwoLongBubbles();
    press(toggleOf("u1"));
    expect(toggleOf("u1")).toHaveAttribute("aria-expanded", "true");

    press(toggleOf("u2"));
    expect(toggleOf("u1")).toHaveAttribute("aria-expanded", "false");
    expect(toggleOf("u2")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByTestId("user-bubble-panel")).toHaveLength(1);
    expect(isRaised(round("u1"))).toBe(false);
    expect(isRaised(round("u2"))).toBe(true);
  });
});
