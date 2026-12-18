// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenderRound } from "../../../stores/historyWindow";
import { ROUND_WINDOW_IDLE_MS } from "./constants";
import { computeKeepRange, useRoundWindow, type RoundRect } from "./useRoundWindow";

function rects(count: number, height: number, scrollTop: number): RoundRect[] {
  return Array.from({ length: count }, (_, index) => ({
    top: index * height - scrollTop,
    bottom: (index + 1) * height - scrollTop,
  }));
}

function makeRounds(count: number): RenderRound[] {
  return Array.from({ length: count }, (_, index) => ({ id: `r${index}`, turns: [] }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("computeKeepRange", () => {
  it("keeps rounds inside the viewport plus margin on both sides", () => {
    // 30 轮 × 200px，视口 [0, 600]，scrollTop 3000，上下各留 1000px。
    expect(computeKeepRange(rects(30, 200, 3000), 0, 600, 1000, 5, false)).toEqual({
      first: 10,
      last: 22,
    });
  });

  it("only trims the top while following the bottom", () => {
    expect(computeKeepRange(rects(30, 200, 5400), 0, 600, 1000, 5, true)).toEqual({
      first: 22,
      last: 29,
    });
  });

  it("keeps at least the minimum round count around one huge round", () => {
    const huge: RoundRect[] = [
      ...rects(10, 100, 0),
      { top: 1000, bottom: 21000 },
      ...rects(10, 100, 0).map((rect) => ({ top: rect.top + 21000, bottom: rect.bottom + 21000 })),
    ].map((rect) => ({ top: rect.top - 10000, bottom: rect.bottom - 10000 }));
    const keep = computeKeepRange(huge, 0, 600, 1000, 5, false);
    expect(keep).not.toBeNull();
    expect(keep!.last - keep!.first + 1).toBeGreaterThanOrEqual(5);
    expect(keep!.first).toBeLessThanOrEqual(10);
    expect(keep!.last).toBeGreaterThanOrEqual(10);
  });

  it("returns null when everything is kept or the list is short", () => {
    expect(computeKeepRange(rects(4, 200, 0), 0, 600, 1000, 5, false)).toBeNull();
    expect(computeKeepRange(rects(8, 200, 0), 0, 600, 1000, 5, false)).toBeNull();
  });
});

describe("useRoundWindow", () => {
  interface WindowProps {
    rounds: RenderRound[];
    latestRoundId: string | null;
    sentByUser?: boolean;
  }

  function setup(count: number, latest = `r${count - 1}`) {
    const container = document.createElement("div");
    const content = document.createElement("div");
    container.appendChild(content);
    document.body.appendChild(container);
    const refs = {
      scrollContainerRef: { current: container },
      contentWrapRef: { current: content },
    };
    const initialProps: WindowProps = { rounds: makeRounds(count), latestRoundId: latest };
    return renderHook((props: WindowProps) => useRoundWindow({ ...props, busy: false, ...refs }), {
      initialProps,
    });
  }

  it("mounts everything until trimmed, and resetToTail keeps the newest rounds", () => {
    const { result } = setup(20);
    expect(result.current.visibleRounds).toHaveLength(20);
    act(() => result.current.resetToTail());
    expect(result.current.visibleRounds.map((round) => round.id)).toEqual([
      "r12",
      "r13",
      "r14",
      "r15",
      "r16",
      "r17",
      "r18",
      "r19",
    ]);
    expect(result.current.hasMoreAbove).toBe(true);
    expect(result.current.hasMoreBelow).toBe(false);
    act(() => result.current.expandUp());
    expect(result.current.visibleRounds[0].id).toBe("r4");
  });

  it("reveal moves the window to a trimmed round and reports unknown rounds", () => {
    const { result } = setup(40);
    act(() => result.current.resetToTail());
    let revealed = false;
    act(() => {
      revealed = result.current.reveal("r5");
    });
    expect(revealed).toBe(true);
    const ids = result.current.visibleRounds.map((round) => round.id);
    expect(ids).toContain("r5");
    expect(ids[0]).toBe("r3");
    expect(result.current.hasMoreBelow).toBe(true);
    act(() => result.current.expandDown());
    expect(result.current.visibleRounds.at(-1)?.id).toBe("r21");
    expect(result.current.reveal("missing")).toBe(false);
  });

  it("jumps back to the tail when a new round is sent while the bottom is trimmed", () => {
    const { result, rerender } = setup(30);
    act(() => result.current.resetToTail());
    act(() => {
      result.current.reveal("r2");
    });
    expect(result.current.hasMoreBelow).toBe(true);
    rerender({ rounds: makeRounds(31), latestRoundId: "r30" });
    expect(result.current.hasMoreBelow).toBe(false);
    expect(result.current.visibleRounds.at(-1)?.id).toBe("r30");
  });

  it("下方已裁掉：连续后台送达不移窗，下一次本人发送仍回到尾窗", () => {
    const { result, rerender } = setup(30);
    act(() => result.current.resetToTail());
    act(() => void result.current.reveal("r2"));
    const visible = () => result.current.visibleRounds.map((round) => round.id);
    const reading = visible();
    expect(reading).toContain("r2");
    for (const count of [31, 32]) {
      rerender({ rounds: makeRounds(count), latestRoundId: `r${count - 1}`, sentByUser: false });
      expect(visible()).toEqual(reading);
      expect(result.current.hasMoreBelow).toBe(true);
    }
    rerender({ rounds: makeRounds(33), latestRoundId: "r32", sentByUser: true });
    expect(visible().at(-1)).toBe("r32");
    expect(result.current.hasMoreBelow).toBe(false);
  });

  it("trims far rounds after the scroll goes idle", () => {
    vi.useFakeTimers();
    const container = document.createElement("div");
    const content = document.createElement("div");
    container.appendChild(content);
    document.body.appendChild(container);
    const rounds = makeRounds(30);
    for (const round of rounds) {
      const row = document.createElement("div");
      row.dataset.roundId = round.id;
      content.appendChild(row);
    }
    Object.defineProperty(container, "clientHeight", { configurable: true, value: 600 });
    Object.defineProperty(container, "scrollHeight", { configurable: true, value: 6000 });
    Object.defineProperty(container, "scrollTop", { configurable: true, value: 3000 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === container) return { top: 0, bottom: 600 } as DOMRect;
      const index = [...content.children].indexOf(this);
      return { top: index * 200 - 3000, bottom: (index + 1) * 200 - 3000 } as DOMRect;
    });
    const { result } = renderHook(() =>
      useRoundWindow({
        rounds,
        latestRoundId: "r29",
        busy: false,
        scrollContainerRef: { current: container },
        contentWrapRef: { current: content },
      }),
    );
    act(() => {
      vi.advanceTimersByTime(ROUND_WINDOW_IDLE_MS);
    });
    // 视口上下各留 max(700, 600) × 2 = 1400px。
    expect(result.current.visibleRounds[0].id).toBe("r8");
    expect(result.current.visibleRounds.at(-1)?.id).toBe("r24");
  });
});
