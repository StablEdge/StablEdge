// @vitest-environment jsdom
/**
 * 问题导航跳转期间暂停渲染窗口的空闲裁剪：移窗后等待落位的那几帧（以及补页期间）若触发
 * 3 秒空闲裁剪，会把刚移进窗口、尚在视口外的目标又裁掉。跳转结束（交还持有）后恢复裁剪。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderRound } from "../../../stores/historyWindow";
import type { RenderTurn } from "../../../stores/chatStore";
import { useQuestionNav } from "../../../components/Chat/useQuestionNav";
import { NAV_JUMP_SETTLE_TIMEOUT_MS } from "../question-nav/useJumpSettle";
import { ROUND_WINDOW_IDLE_MS } from "./constants";
import { useRoundWindow } from "./useRoundWindow";

const ROUND_COUNT = 30;
const ROUND_HEIGHT = 200;
const SCROLL_TOP = 3000;
const VIEWPORT = 600;

class ResizeObserverMock {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

function makeRounds(count: number): RenderRound[] {
  return Array.from({ length: count }, (_, index) => ({ id: `r${index}`, turns: [] }));
}

function userTurn(id: string): RenderTurn {
  return {
    turnId: id,
    role: "user",
    createdAt: 1,
    endedAt: 1,
    userText: id,
    parts: [],
    toolCalls: [],
  };
}

/** 30 轮 × 200px 全部挂载，视口停在 3000（与 useRoundWindow.test 的裁剪用例同一几何）。 */
function setup() {
  const container = document.createElement("div");
  const content = document.createElement("div");
  container.appendChild(content);
  document.body.appendChild(container);
  const rounds = makeRounds(ROUND_COUNT);
  for (const round of rounds) {
    const row = document.createElement("div");
    row.dataset.roundId = round.id;
    content.appendChild(row);
  }
  Object.defineProperty(container, "clientHeight", { configurable: true, value: VIEWPORT });
  Object.defineProperty(container, "scrollHeight", {
    configurable: true,
    value: ROUND_COUNT * ROUND_HEIGHT,
  });
  Object.defineProperty(container, "scrollTop", { configurable: true, value: SCROLL_TOP });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this === container) return { top: 0, bottom: VIEWPORT } as DOMRect;
    const index = [...content.children].indexOf(this);
    return {
      top: index * ROUND_HEIGHT - SCROLL_TOP,
      bottom: (index + 1) * ROUND_HEIGHT - SCROLL_TOP,
    } as DOMRect;
  });
  const scrollContainerRef = { current: container };
  const contentWrapRef = { current: content };
  // 导航里多一条还没加载的问题：点它走待定位分支，一直等到落定超时。
  const anchors = [{ turnId: "not-loaded", content: "早先的问题", seqNo: 1 }].concat(
    rounds.map((round, index) => ({ turnId: round.id, content: round.id, seqNo: index + 2 })),
  );
  const turns = rounds.map((round) => userTurn(round.id));
  return renderHook(() => {
    const roundWindow = useRoundWindow({
      rounds,
      latestRoundId: rounds[ROUND_COUNT - 1].id,
      busy: false,
      scrollContainerRef,
      contentWrapRef,
    });
    const questionNav = useQuestionNav({
      turns,
      questionAnchors: anchors,
      scrollContainerRef,
      contentRef: contentWrapRef,
      revealRound: () => false,
      trimPauseRef: roundWindow.trimPauseRef,
    });
    return { roundWindow, questionNav };
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  // 帧回调不执行：补页请求不发出，跳转停在待定位，直到落定超时。
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("useRoundWindow × useQuestionNav：跳转期间暂停空闲裁剪", () => {
  it("待定位期间空闲到期也不裁剪；跳转结束（超时交还）后下一次空闲才裁", async () => {
    const { result } = setup();
    expect(result.current.questionNav.jumping).toBe(false);

    act(() => void result.current.questionNav.scrollToQuestion(0));
    expect(result.current.questionNav.jumping).toBe(true);
    expect(result.current.roundWindow.trimPauseRef.current).toBe(true);

    act(() => {
      vi.advanceTimersByTime(ROUND_WINDOW_IDLE_MS);
    });
    expect(result.current.roundWindow.visibleRounds).toHaveLength(ROUND_COUNT);

    // 落定超时（10s）：撤加载层、交还持有，暂停随之解除。
    await act(async () => {
      vi.advanceTimersByTime(NAV_JUMP_SETTLE_TIMEOUT_MS - ROUND_WINDOW_IDLE_MS);
    });
    expect(result.current.questionNav.jumping).toBe(false);
    expect(result.current.roundWindow.trimPauseRef.current).toBe(false);

    act(() => {
      vi.advanceTimersByTime(ROUND_WINDOW_IDLE_MS);
    });
    // 视口上下各留 max(700, 600) × 2 = 1400px。
    expect(result.current.roundWindow.visibleRounds[0].id).toBe("r8");
    expect(result.current.roundWindow.visibleRounds.at(-1)?.id).toBe("r24");
  });
});
