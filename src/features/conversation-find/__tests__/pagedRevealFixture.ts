/**
 * 一次性跳转（问题卡 / 全局搜索）集成测试共用数据与步进辅助：从库里分页打开的历史对话。
 * 与 notificationReveal.integration.test.tsx 的装置同构；渲染装置见 pagedRevealHarness.tsx。
 *
 * 使用方需在测试文件里自行 vi.mock uiPreferencesStore / MiniMonacoDiff / editorStore
 * （vi.mock 只在测试文件内提升生效），并在 beforeEach 里 vi.useFakeTimers()。
 */
import { act, fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { useChatStore } from "../../../stores/chatStore";
import { FIND_REVEAL_MAX_FRAMES } from "../constants";
import { useConversationFindStore } from "../conversationFindStore";

export const PAGED_THREAD = "thread-paged-reveal";
export const PAGED_HISTORY = 250;
export const PAGED_PAGE_START = 200;
export const PAGED_STREAMED = 30;
export const PAGED_VIEWPORT_PX = 500;
export const PAGED_CONTENT_PX = 5000;
/** 贴底时容器应处的 scrollTop。 */
export const PAGED_BOTTOM_TOP = PAGED_CONTENT_PX - PAGED_VIEWPORT_PX;
/** 偶数 seqNo 是用户段、奇数是同轮的助手回答。 */
const USER_PARITY = 2;

export function segmentId(seqNo: number): string {
  return `seg-${seqNo}`;
}

export function segment(seqNo: number): ChatSegment {
  const user = seqNo % USER_PARITY === 0;
  const round = Math.floor(seqNo / USER_PARITY);
  return {
    id: segmentId(seqNo),
    threadId: PAGED_THREAD,
    turnId: user ? `u${round}` : `a${round}`,
    seqNo,
    createdAt: seqNo,
    role: user ? "user" : "assistant",
    segType: user ? "user" : "assistant_final",
    content: `content ${seqNo}`,
  };
}

export function range(from: number, to: number): ChatSegment[] {
  return Array.from({ length: to - from }, (_, index) => segment(from + index));
}

/** 最后一轮助手继续流式输出的新段（不产生新用户轮）。 */
export function streamed(from: number, to: number): ChatSegment[] {
  const lastAssistantTurn = segment(PAGED_HISTORY - 1).turnId;
  return range(from, to).map((item) => ({
    ...item,
    turnId: lastAssistantTurn,
    role: "assistant",
    segType: "assistant_final",
  }));
}

export const lockSpy = vi.fn();
export const scrollIntoView = vi.fn();
const scrollTops = new WeakMap<Element, number>();

export function container(): HTMLElement {
  return screen.getByTestId("history-sentinel").closest<HTMLElement>(".overflow-y-auto")!;
}

function textPattern(seqNo: number): RegExp {
  return new RegExp(`content ${seqNo}(?!\\d)`);
}

/** 同一轮的连续正文段会合并成一块输出，按正文文字判断该段是否已挂载。 */
export function mounted(seqNo: number): boolean {
  return textPattern(seqNo).test(document.body.textContent ?? "");
}

/** 带 attr 且正文含该段文字的节点（查找 / 定位打标的分段根）。 */
export function rootContaining(seqNo: number, attr: string): HTMLElement | undefined {
  const pattern = textPattern(seqNo);
  return Array.from(container().querySelectorAll<HTMLElement>(`[${attr}]`)).find((node) =>
    pattern.test(node.textContent ?? ""),
  );
}

export function append(extra: ChatSegment[]) {
  act(() =>
    useChatStore.setState((s) => ({
      segmentsByThread: {
        ...s.segmentsByThread,
        [PAGED_THREAD]: [...(s.segmentsByThread[PAGED_THREAD] ?? []), ...extra],
      },
    })),
  );
}

/** 推进足够多帧（假计时器同时接管 rAF）。 */
export function frames() {
  for (let index = 0; index < FIND_REVEAL_MAX_FRAMES; index += 1) {
    act(() => {
      vi.advanceTimersToNextFrame();
    });
  }
}

export function elapse(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** 用户自己滚回底部（scroll 事件解锁贴底）。 */
export function scrollToBottom() {
  const box = container();
  act(() => {
    box.scrollTop = PAGED_BOTTOM_TOP;
    fireEvent.scroll(box);
  });
}

/** 容器几何：jsdom 没有布局，统一给出固定内容高度与视口高度。 */
export function installScrollGeometry() {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(PAGED_CONTENT_PX);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(PAGED_VIEWPORT_PX);
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get(this: Element) {
      return scrollTops.get(this) ?? 0;
    },
    set(this: Element, value: number) {
      scrollTops.set(this, value);
    },
  });
}

/** 每条用例前：清空定位请求，装入「全量在内存、只渲染最后一页」的历史对话。 */
export function seedPagedThread(
  extraState: Partial<ReturnType<typeof useChatStore.getState>> = {},
) {
  lockSpy.mockReset();
  scrollIntoView.mockReset();
  HTMLElement.prototype.scrollIntoView = scrollIntoView as unknown as HTMLElement["scrollIntoView"];
  useConversationFindStore.setState({ byThread: {}, revealByThread: {} });
  useChatStore.setState({
    switchThread: vi.fn() as never,
    segmentsByThread: { [PAGED_THREAD]: range(0, PAGED_HISTORY) },
    renderPagesByThread: {
      [PAGED_THREAD]: {
        segments: range(PAGED_PAGE_START, PAGED_HISTORY),
        hasMoreBefore: true,
        minSeqNo: PAGED_PAGE_START,
        maxSeqNo: PAGED_HISTORY - 1,
        totalCount: PAGED_HISTORY,
        revision: 1,
        loadingEarlier: false,
      },
    },
    ...extraState,
  });
}
